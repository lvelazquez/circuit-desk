// The project service: open projects, read them, edit them with undo, and write copies and
// exports. The MCP server uses it directly; the desktop app will use it from Electron's main process.
// Numbers facing people and tools are 1-based (steps 1–32, patterns 1–8, scenes 1–16), as on the device.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import * as N from "@circuit-desk/ncs";
import * as X from "@circuit-desk/export";
import * as P from "@circuit-desk/patch";
import { HACKS_PATCHES, hacksPatch } from "@circuit-desk/patch/hacks";
import { LiveLink, type LinkOptions, type LinkStatus } from "@circuit-desk/live";
import { checkWritable, defaultPaths, isInside, type DeskPaths } from "./paths.ts";
import { DEFAULT_FIRMWARE, FIRMWARES, firmwareProfile, type FirmwareId, type FirmwareProfile } from "./firmware.ts";
import { loadComponentsTables, type ComponentsTables } from "./components-tables.ts";
import * as C from "./card.ts";
import { collectOwnSynth, ownRestoreOps, sourceLabel, type OwnRestoreOptions } from "./own-synth-backup.ts";
import { AudioFormatError, convertSample, PACK_SAMPLE_WORDS, SAMPLE_RATE, sampleWords } from "./audio.ts";

export interface PackPatchOut { record: number; name: string; category: string; ownSynthData: boolean }
export interface PatchOut {
  synth: 1 | 2;
  name: string;
  /** Raw byte per parameter id (packages/patch PATCH_PARAMS). */
  values: Record<string, number>;
  /** Values outside the guide's ranges, as stored (kept as they are unless edited). */
  problems: string[];
  status: N.FieldStatus;
  evidence: string;
}

export interface OwnSynthOut {
  track: 1 | 2;
  engine: P.OwnEngine;
  engineName: string;
  name: string;
  /** The record's own sum (bytes 4..39). */
  recordState: "ok" | "bad-sum";
  /** The project blocks' 16-bit sum. */
  projectSumOk: boolean;
  extension: "0xCB" | "0xCA" | null;
  /** The 8-operator FM record's sum, when the project carries one. */
  fm8: "ok" | "bad-sum" | null;
  pages: P.OwnPage[];
  status: N.FieldStatus;
  evidence: string;
}

function synthIndex(synth: number): 0 | 1 {
  if (synth !== 1 && synth !== 2) throw new ServiceError(`synth must be 1 or 2, got ${synth}`);
  return (synth - 1) as 0 | 1;
}
export interface PackBankOut { bank: number; file: string; patches: PackPatchOut[] }

export const TRACKS = [...N.NOTE_TRACKS, ...N.DRUM_TRACKS] as const;
export type TrackName = (typeof TRACKS)[number];
export type NoteTrackName = (typeof N.NOTE_TRACKS)[number];
export type DrumTrackName = (typeof N.DRUM_TRACKS)[number];
/** Step length by sync-rate index, at 480 ticks a quarter note. */
export const SYNC_RATES = ["1/32T", "1/32", "1/16T", "1/16", "1/8T", "1/8", "1/4T", "1/4"] as const;
export type SyncRate = (typeof SYNC_RATES)[number];
/** Play directions, by the stored value (Circuit Tracks User Guide v2, Pattern Settings pads 29–32). */
export const DIRECTIONS = ["forward", "reverse", "ping-pong", "random"] as const;
export type Direction = (typeof DIRECTIONS)[number];

const UNDO_LIMIT = 200;

export interface ProjectListing { path: string; pack: string; file: string; name: string; problem: N.NcsProblem | null }

/**
 * Per-track MIDI settings for playback to a MIDI port and for exports: one channel per track
 * (1–16, Synth 1 … Drum 4) and one note per drum track (0–127). Absent: the Circuit's defaults.
 */
export interface MidiMapIn { channels?: readonly number[]; drumNotes?: readonly number[] }

/** The 0-based arrange options for a MidiMapIn; a list left out keeps the Circuit's. */
function midiOptions(m: MidiMapIn | undefined): Pick<X.ArrangeOptions, "channels" | "drumNotes"> {
  if (!m) return {};
  if ((m.channels !== undefined && !Array.isArray(m.channels)) || (m.drumNotes !== undefined && !Array.isArray(m.drumNotes))) throw new ServiceError("a MIDI map has channels (8, 1–16) and drumNotes (4, 0–127)");
  const channels = m.channels?.map((c) => c - 1) ?? X.DEFAULT_CHANNELS, drumNotes = m.drumNotes ?? X.DEFAULT_DRUM_NOTES;
  try { X.checkMidiMap(channels, drumNotes); } catch (e) { throw new ServiceError((e as Error).message); }
  return { channels, drumNotes: [...drumNotes] };
}

/** A template or project file name from a person or a tool: plain characters, no folders. */
function fileStem(name: unknown, what: string): string {
  const stem = String(name ?? "").replace(/\.ncs$/i, "").trim();
  if (!stem || stem.length > 64 || stem.startsWith(".") || !/^[\w .()+-]+$/.test(stem)) {
    throw new ServiceError(`${what} is 1–64 letters, digits, spaces or . ( ) + - _, without folders; got "${String(name)}"`);
  }
  return stem;
}

/** The built-in template: an empty project with a new device project's defaults. */
export const BLANK_TEMPLATE = "Blank";
export interface TemplateOut { name: string; builtIn: boolean; path: string | null }

export interface NoteOut { note: number; velocity: number; gate: number; micro: number }
export interface NoteStepOut { step: number; probability: number; notes: NoteOut[] }
export interface DrumStepOut { step: number; velocity: number; probability: number; sampleFlip: number | null; microSteps: number[] }
export interface PatternSettingsOut { firstStep: number; lastStep: number; syncRate: SyncRate; direction: Direction }

export interface NoteStepIn { step: number; notes: NoteOut[]; probability?: number }
/** One automation point: step 1–32, sixth of the step 1–6 (default 1), value 0–127 or null to remove. */
export interface AutomationPointIn { step: number; micro?: number; value: number | null }
/** `sampleFlip`: the drum's sample slot for this hit (null = the track's own sample); only `applyEdits` writes it. */
export interface DrumStepIn { step: number; velocity: number; probability?: number; microSteps?: number[]; sampleFlip?: number | null }
/** One piece of a batch edit (`applyEdits`): note-track steps or drum steps of one pattern. */
export type StepEdit =
  | { kind: "notes"; track: NoteTrackName; pattern: number; steps: NoteStepIn[] }
  | { kind: "drums"; drum: DrumTrackName; pattern: number; steps: DrumStepIn[] };
/** A recorded or captured take: steps whose notes it replaces, and whole lanes (lane 1–12, 192 points each). */
export interface TakeIn { steps: NoteStepIn[]; lanes?: { lane: number; points: (number | null)[] }[] }

/** Noted for each saved copy: which file it came from, so its pack's samples and patches are still found. */

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

interface Open {
  id: string;
  path: string;
  original: Uint8Array;
  project: N.Project;
  undo: N.Project[];
  redo: N.Project[];
  savedTo: string | null;
  /** The file at `path` as last read or saved by the app. */
  disk: Uint8Array;
  /** The file whose pack folder gives the samples and patches: `path`, or what a copy was saved from. */
  source: string;
}

/**
 * The built-in Blank template. Its synths get the Programmer's Reference default patch: all-zero
 * patch bytes would be silent. Not checked against what a new device project holds.
 */
function blankWithSounds(): Uint8Array {
  const init = P.initPatchBytes();
  return [0, 1].reduce((p, s) => N.writePatch(p, s, init), { bytes: N.blankProject() }).bytes;
}

export class ServiceError extends Error {
  constructor(message: string) { super(message); this.name = "ServiceError"; }
}

function trackIndex(name: string): number {
  const i = (TRACKS as readonly string[]).indexOf(name);
  if (i < 0) throw new ServiceError(`no track "${name}"; tracks are ${TRACKS.join(", ")}`);
  return i;
}

function one(what: string, v: number, max: number): number {
  if (!Number.isInteger(v) || v < 1 || v > max) throw new ServiceError(`${what} must be 1–${max}, got ${v}`);
  return v - 1;
}

const settingsOut = (s: N.PatternSettings): PatternSettingsOut => ({
  firstStep: s.firstStep + 1, lastStep: s.lastStep + 1, syncRate: SYNC_RATES[s.syncRate & 7] ?? "1/16", direction: DIRECTIONS[s.direction] ?? "forward",
});
const maskToList = (m: number): number[] => [0, 1, 2, 3, 4, 5].filter((k) => (m >> k) & 1).map((k) => k + 1);

function midiIndex(track: number): 0 | 1 {
  if (track !== 1 && track !== 2) throw new ServiceError(`MIDI track must be 1 or 2, got ${track}`);
  return track === 1 ? 0 : 1;
}

/** A pattern's arpeggiator with its rate by name; null = the pattern's own sync rate. */
const arpOut = (a: ReturnType<typeof N.readArpSettings>) => ({ ...a, rate: a.rate === null ? null : SYNC_RATES[a.rate]! });
export type ArpIn = Partial<Omit<N.Arpeggiator, "rate"> & { on: boolean; rate: SyncRate | null }>;

export interface ChainRuleIn { times: number; then: number; orElse?: number | null }
const ruleOut = (r: N.ChainRule | null) => r && { times: r.times, then: r.b + 1, orElse: r.c === null ? null : r.c + 1 };

/** One backed-up patch as a person picks it. */
const ownBackupRow = (e: P.OwnBackupEntry, entry: number) => ({
  entry, source: e.source, where: sourceLabel(e.source), name: e.name, engine: e.engine, engineName: P.OWN_ENGINE_NAMES[e.engine], recordState: e.state, fm8: e.fm8 !== null,
});

export class ProjectService {
  readonly paths: DeskPaths;
  private readonly open = new Map<string, Open>();
  private nextId = 1;
  private live: X.LiveTemplates | null = null;

  private firmwareId: FirmwareId = DEFAULT_FIRMWARE;

  private readonly liveOptions: LinkOptions;
  private liveLink: LiveLink | null = null;
  private readonly cardOpts: { volumeProbe?: C.VolumeProbe; afterCardWrite?: (path: string) => void };

  /**
   * `live`: options for the Live link (Producer Pal's URL defaults to CIRCUIT_DESK_LIVE_URL, else
   * http://localhost:3350/mcp). Nothing connects until the link is turned on or a push is asked for.
   * `volumeProbe` says whether a mounted volume is removable media; `afterCardWrite` is a test hook (card.ts).
   */
  constructor(paths: DeskPaths = defaultPaths(), opts: { live?: LinkOptions; volumeProbe?: C.VolumeProbe; afterCardWrite?: (path: string) => void } = {}) {
    this.paths = paths;
    const url = opts.live?.url ?? process.env["CIRCUIT_DESK_LIVE_URL"];
    this.liveOptions = { ...opts.live, ...(url ? { url } : {}) };
    this.cardOpts = { ...(opts.volumeProbe ? { volumeProbe: opts.volumeProbe } : {}), ...(opts.afterCardWrite ? { afterCardWrite: opts.afterCardWrite } : {}) };
  }

  /** The firmware the user's device runs, and the ones Circuit Desk knows. */
  firmware(): { current: FirmwareProfile; available: readonly FirmwareProfile[] } {
    return { current: firmwareProfile(this.firmwareId), available: FIRMWARES };
  }

  /** Chooses the firmware. It changes validation and preview labels, never the bytes kept. */
  setFirmware(id: string): FirmwareProfile {
    try { this.firmwareId = firmwareProfile(id).id; } catch (e) { throw new ServiceError((e as Error).message); }
    return firmwareProfile(this.firmwareId);
  }

  /** Every .ncs file under `folder` (default: the library), with its name or why it is not a project. */
  listProjects(folder = this.paths.library): ProjectListing[] {
    if (!existsSync(folder)) throw new ServiceError(`no folder ${folder}`);
    const out: ProjectListing[] = [];
    const walk = (d: string): void => {
      for (const n of readdirSync(d).sort()) {
        if (n.startsWith(".")) continue; // macOS writes ._ files on cards
        const p = join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.ncs$/i.test(n)) {
          const b = new Uint8Array(readFileSync(p));
          const problem = N.projectProblem(b);
          const parts = relative(folder, p).split(/[\\/]/);
          const pack = parts.length >= 3 && parts.at(-2) === "Sessions" ? parts.at(-3)! : dirname(relative(folder, p));
          out.push({ path: p, pack, file: n, name: problem ? "" : N.readHeader(N.openProject(b)).name, problem });
        }
      }
    };
    walk(folder);
    return out;
  }

  openProject(path: string): { id: string; path: string } {
    const abs = resolve(path);
    for (const o of this.open.values()) if (o.path === abs) return { id: o.id, path: abs };
    let project: N.Project;
    try { project = N.openProject(new Uint8Array(readFileSync(abs))); } catch (e) { throw new ServiceError((e as Error).message); }
    const id = `p${this.nextId++}`;
    this.open.set(id, { id, path: abs, original: project.bytes.slice(), project, undo: [], redo: [], savedTo: null, disk: project.bytes.slice(), source: this.sourceOf(abs) });
    return { id, path: abs };
  }

  closeProject(id: string): void {
    this.get(id);
    this.open.delete(id);
    if (this.liveLink?.following === id) void this.liveLink.stop();
  }

  openProjects(): { id: string; path: string; name: string; edits: number }[] {
    return [...this.open.values()].map((o) => ({ id: o.id, path: o.path, name: N.readHeader(o.project).name, edits: o.undo.length }));
  }

  private get(id: string): Open {
    const o = this.open.get(id);
    if (!o) throw new ServiceError(`no open project "${id}"; open one with open_project`);
    return o;
  }

  /** The current bytes of an open project (a copy). */
  bytes(id: string): Uint8Array { return this.get(id).project.bytes.slice(); }

  private apply(o: Open, next: N.Project): void {
    o.undo.push(o.project);
    if (o.undo.length > UNDO_LIMIT) o.undo.shift();
    o.redo = [];
    o.project = next;
  }

  private edit(id: string, f: (p: N.Project) => N.Project): N.ChangedRange[] {
    const o = this.get(id);
    let next: N.Project;
    try { next = f(o.project); } catch (e) { throw e instanceof RangeError ? new ServiceError(e.message) : e; }
    const changed = N.changedRanges(o.project.bytes, next.bytes);
    if (changed.length) { this.apply(o, next); this.liveChanged(id); }
    return changed;
  }

  undo(id: string): boolean {
    const o = this.get(id), prev = o.undo.pop();
    if (!prev) return false;
    o.redo.push(o.project); o.project = prev; this.liveChanged(id); return true;
  }

  redo(id: string): boolean {
    const o = this.get(id), next = o.redo.pop();
    if (!next) return false;
    o.undo.push(o.project); o.project = next; this.liveChanged(id); return true;
  }

  summary(id: string) {
    const o = this.get(id), p = o.project;
    const header = N.readHeader(p);
    const tracks = TRACKS.map((name, t) => {
      const used: number[] = [];
      for (let i = 0; i < N.PATTERNS_PER_TRACK; i++) {
        const has = t < 4 ? N.readNotePattern(p, t, i).steps.some((s) => s.units.some((u) => u.on)) : N.readDrumPattern(p, t - 4, i).steps.some((s) => s.velocity > 0);
        if (has) used.push(i + 1);
      }
      return { track: name, patternsWithNotes: used };
    });
    const trailer = N.readTrailer(p);
    return {
      id, path: o.path, name: header.name,
      tempo: { value: header.tempo, status: "partial: reads as BPM, not confirmed on a device" },
      swing: { value: header.swing, status: "partial: reads as percent, 50 = none" },
      tracks,
      savedScenes: N.readScenes(p).flatMap((s, e) => (s.saved ? [e + 1] : [])),
      circuitHacksData: {
        bytesAfterStockPart: trailer.length, extraLanes: trailer.extraLanes, sceneRules: trailer.sceneRules,
        sceneChains: trailer.sceneChains, macro2Lanes: trailer.macro2Lanes,
        /** MIDI 1 / 2's own-synth engine saved in the project (see getOwnSynth), or null. */
        ownSynth: ([0, 1] as const).map((t) => { const o = N.readProjectOwnSynth(p, t); return o ? P.OWN_ENGINE_NAMES[o.patch.engine] : null; }),
        usedByDevice: firmwareProfile(this.firmwareId).circuitHacks,
      },
      firmware: this.firmwareId,
      edits: o.undo.length, canRedo: o.redo.length > 0,
      unsaved: !sameBytes(o.project.bytes, o.disk),
    };
  }

  getPattern(id: string, track: TrackName, pattern: number) {
    const p = this.get(id).project, t = trackIndex(track), i = one("pattern", pattern, 8);
    if (t < 4) {
      const m = N.readNotePattern(p, t, i);
      const steps: NoteStepOut[] = m.steps.flatMap((s, k) => {
        const notes = s.units.filter((u) => u.on).map((u) => ({ note: u.note, velocity: u.velocity, gate: u.gate, micro: u.micro }));
        return notes.length ? [{ step: k + 1, probability: s.probability, notes }] : [];
      });
      return { track, pattern, kind: "notes" as const, settings: settingsOut(m.settings), steps, units: "gate and micro in sixths of a step; probability 0–7, 7 = always" };
    }
    const m = N.readDrumPattern(p, t - 4, i);
    const steps: DrumStepOut[] = m.steps.flatMap((s, k) => s.velocity === 0 ? [] : [{
      step: k + 1, velocity: s.velocity & 127, probability: s.probability & 7, sampleFlip: s.sampleFlip === 0xff ? null : s.sampleFlip, microSteps: maskToList(s.microSteps & 63 || 1),
    }]);
    return { track, pattern, kind: "drums" as const, settings: settingsOut(m.settings), steps, units: "microSteps: which of the step's 6 sixths sound; probability 0–7, 7 = always" };
  }

  /** Replaces the notes of each listed step; other steps are untouched. */
  setSteps(id: string, track: NoteTrackName, pattern: number, steps: readonly NoteStepIn[]): N.ChangedRange[] {
    const t = trackIndex(track), i = one("pattern", pattern, 8);
    if (t >= 4) throw new ServiceError(`${track} is a drum track: use set_drum_steps`);
    return this.edit(id, (p) => {
      const m = N.readNotePattern(p, t, i);
      for (const s of steps) {
        const st = m.steps[one("step", s.step, 32)]!;
        if (s.notes.length > N.UNITS) throw new ServiceError(`step ${s.step}: a step holds at most ${N.UNITS} notes, got ${s.notes.length}`);
        st.units = st.units.map((u, k) => {
          const n = s.notes[k];
          return n ? { on: true, note: n.note, velocity: n.velocity, gate: n.gate, micro: n.micro, tie: false } : { ...u, on: false };
        });
        if (s.probability !== undefined) st.probability = s.probability;
      }
      return N.writeNotePattern(p, t, i, m);
    });
  }

  /**
   * A recorded take, as one undoable edit: the listed steps' notes (as `setSteps`) and whole
   * automation lanes (192 points each, null = no value). Note tracks only.
   */
  recordTake(id: string, track: NoteTrackName, pattern: number, take: TakeIn): N.ChangedRange[] {
    const t = trackIndex(track), i = one("pattern", pattern, 8);
    if (t >= 4) throw new ServiceError(`${track} is a drum track: recording is for Synth 1/2 and MIDI 1/2`);
    return this.edit(id, (p) => N.writeNotePattern(p, t, i, this.applyTake(N.readNotePattern(p, t, i), take)));
  }

  /**
   * Captured playing as a new pattern, as one undoable edit: into the next pattern of `track` after
   * `after` (1–8) that has no notes and no automation (CIRCUIT-HACKS lanes included), wrapping round.
   * Its steps 1–`length` play.
   */
  capturePattern(id: string, track: NoteTrackName, after: number, length: number, take: TakeIn): { pattern: number; changed: N.ChangedRange[] } {
    const t = trackIndex(track), from = one("pattern", after, 8), last = one("length", length, 32);
    if (t >= 4) throw new ServiceError(`${track} is a drum track: capture is for Synth 1/2 and MIDI 1/2`);
    const p = this.get(id).project;
    const free = [1, 2, 3, 4, 5, 6, 7, 8].map((k) => (from + k) % 8).find((k) => N.patternIsEmpty(p, t, k));
    if (free === undefined) throw new ServiceError(`${track} has no empty pattern to capture into: clear one first`);
    const changed = this.edit(id, (q) => {
      const m = this.applyTake(N.readNotePattern(q, t, free), take);
      m.settings.firstStep = 0; m.settings.lastStep = last;
      return N.writeNotePattern(q, t, free, m);
    });
    return { pattern: free + 1, changed };
  }

  private applyTake(m: N.NotePattern, take: TakeIn): N.NotePattern {
    for (const s of take.steps) {
      const st = m.steps[one("step", s.step, 32)]!;
      if (s.notes.length > N.UNITS) throw new ServiceError(`step ${s.step}: a step holds at most ${N.UNITS} notes, got ${s.notes.length}`);
      for (const n of s.notes) {
        if (!Number.isInteger(n.note) || n.note < 0 || n.note > 127) throw new ServiceError(`step ${s.step}: note must be 0–127, got ${n.note}`);
        if (!Number.isInteger(n.velocity) || n.velocity < 1 || n.velocity > 127) throw new ServiceError(`step ${s.step}: velocity must be 1–127, got ${n.velocity}`);
        if (!Number.isInteger(n.gate) || n.gate < 1 || n.gate > 96) throw new ServiceError(`step ${s.step}: gate must be 1–96 sixths, got ${n.gate}`);
        if (!Number.isInteger(n.micro) || n.micro < 0 || n.micro > 5) throw new ServiceError(`step ${s.step}: micro must be 0–5, got ${n.micro}`);
      }
      st.units = st.units.map((u, k) => {
        const n = s.notes[k];
        return n ? { on: true, note: n.note, velocity: n.velocity, gate: n.gate, micro: n.micro, tie: false } : { ...u, on: false };
      });
    }
    for (const l of take.lanes ?? []) {
      const k = one("lane", l.lane, N.NLANES);
      if (l.points.length !== N.LANE) throw new ServiceError(`lane ${l.lane}: ${N.LANE} points, got ${l.points.length}`);
      const lane = new Uint8Array(N.LANE);
      l.points.forEach((v, j) => {
        if (v !== null && (!Number.isInteger(v) || v < 0 || v > 127)) throw new ServiceError(`lane ${l.lane}: a value is 0–127 or null, got ${v}`);
        lane[j] = v === null ? 0xff : v;
      });
      m.lanes[k] = lane;
    }
    return m;
  }

  setDrumSteps(id: string, track: DrumTrackName, pattern: number, steps: readonly DrumStepIn[]): N.ChangedRange[] {
    const t = trackIndex(track), i = one("pattern", pattern, 8);
    if (t < 4) throw new ServiceError(`${track} is a note track: use set_steps`);
    return this.edit(id, (p) => {
      const m = N.readDrumPattern(p, t - 4, i);
      for (const s of steps) {
        const st = m.steps[one("step", s.step, 32)]!;
        st.velocity = s.velocity;
        if (s.probability !== undefined) st.probability = (st.probability & ~7) | s.probability;
        if (s.microSteps !== undefined) {
          const mask = s.microSteps.reduce((a, k) => a | (1 << one("micro-step", k, 6)), 0);
          st.microSteps = mask === 1 ? 0 : mask;
        }
      }
      return N.writeDrumPattern(p, t - 4, i, m);
    });
  }

  /**
   * Several step edits, on any tracks and patterns, as ONE undoable edit (a group move across drums,
   * a paste). Same step semantics as `setSteps` / `setDrumSteps`, except that a drum step written
   * with velocity 0 is cleared completely (probability back to always, sample, micro-steps), so a
   * moved hit leaves nothing behind. Every edit is validated before anything is written.
   */
  applyEdits(id: string, edits: readonly StepEdit[]): N.ChangedRange[] {
    if (!Array.isArray(edits) || !edits.length) throw new ServiceError("applyEdits: at least one edit");
    const plan = edits.map((e) => {
      if (e.kind === "notes") {
        const t = trackIndex(e.track), i = one("pattern", e.pattern, 8);
        if (t >= 4) throw new ServiceError(`${e.track} is a drum track: use kind "drums"`);
        return { t, i, e };
      }
      const t = trackIndex(e.drum), i = one("pattern", e.pattern, 8);
      if (t < 4) throw new ServiceError(`${e.drum} is a note track: use kind "notes"`);
      return { t, i, e };
    });
    return this.edit(id, (p) => {
      const notes = new Map<string, N.NotePattern>(), drums = new Map<string, N.DrumPattern>();
      for (const { t, i, e } of plan) {
        if (e.kind === "notes") {
          const m = notes.get(`${t}/${i}`) ?? N.readNotePattern(p, t, i);
          notes.set(`${t}/${i}`, m);
          for (const s of e.steps) {
            const st = m.steps[one("step", s.step, 32)]!;
            if (s.notes.length > N.UNITS) throw new ServiceError(`step ${s.step}: a step holds at most ${N.UNITS} notes, got ${s.notes.length}`);
            st.units = st.units.map((u, k) => {
              const n = s.notes[k];
              return n ? { on: true, note: n.note, velocity: n.velocity, gate: n.gate, micro: n.micro, tie: false } : { ...u, on: false };
            });
            if (s.probability !== undefined) st.probability = s.probability;
          }
        } else {
          const m = drums.get(`${t}/${i}`) ?? N.readDrumPattern(p, t - 4, i);
          drums.set(`${t}/${i}`, m);
          for (const s of e.steps) {
            const st = m.steps[one("step", s.step, 32)]!;
            if (s.velocity === 0) { st.velocity = 0; st.probability = 7; st.sampleFlip = 0xff; st.microSteps = 0; continue; }
            st.velocity = s.velocity;
            if (s.probability !== undefined) st.probability = (st.probability & ~7) | s.probability;
            if (s.sampleFlip !== undefined) st.sampleFlip = s.sampleFlip ?? 0xff;
            if (s.microSteps !== undefined) {
              const mask = s.microSteps.reduce((a: number, k: number) => a | (1 << one("micro-step", k, 6)), 0);
              st.microSteps = mask === 1 ? 0 : mask;
            }
          }
        }
      }
      let q = p;
      for (const [key, m] of notes) { const [t, i] = key.split("/").map(Number) as [number, number]; q = N.writeNotePattern(q, t, i, m); }
      for (const [key, m] of drums) { const [t, i] = key.split("/").map(Number) as [number, number]; q = N.writeDrumPattern(q, t - 4, i, m); }
      return q;
    });
  }

  setPatternSettings(id: string, track: TrackName, pattern: number, s: { firstStep?: number; lastStep?: number; syncRate?: SyncRate; direction?: Direction }): N.ChangedRange[] {
    const t = trackIndex(track), i = one("pattern", pattern, 8);
    return this.edit(id, (p) => {
      const m = t < 4 ? N.readNotePattern(p, t, i) : N.readDrumPattern(p, t - 4, i);
      if (s.firstStep !== undefined) m.settings.firstStep = one("first step", s.firstStep, 32);
      if (s.lastStep !== undefined) m.settings.lastStep = one("last step", s.lastStep, 32);
      if (s.syncRate !== undefined) m.settings.syncRate = SYNC_RATES.indexOf(s.syncRate);
      if (s.direction !== undefined) {
        const d = DIRECTIONS.indexOf(s.direction);
        if (d < 0) throw new ServiceError(`direction is one of ${DIRECTIONS.join(", ")}`);
        m.settings.direction = d;
      }
      if (m.settings.firstStep > m.settings.lastStep) throw new ServiceError(`first step ${m.settings.firstStep + 1} is after last step ${m.settings.lastStep + 1}`);
      const next = t < 4 ? N.writeNotePattern(p, t, i, m as N.NotePattern) : N.writeDrumPattern(p, t - 4, i, m as N.DrumPattern);
      // As on the device: choosing a direction turns CIRCUIT-HACKS' own play order off.
      return s.direction !== undefined && firmwareProfile(this.firmwareId).circuitHacks ? N.writePlayOrder(next, t, i, null) : next;
    });
  }

  // CIRCUIT-HACKS sequencer data of one pattern (packages/ncs hacksedit.ts), as the release candidates
  // read it. `partial`: from the firmware's builder, not checked on a device. An official firmware ignores it.

  /** The CIRCUIT-HACKS sequencer data of a pattern: the mods of the steps that have any. */
  getSequencerMods(id: string, track: TrackName, pattern: number) {
    const p = this.get(id).project, t = trackIndex(track), i = one("pattern", pattern, 8);
    const drum = t < 4 ? null : N.readDrumStepBytes(p, t - 4, i);
    const mods = t < 4 ? N.readNotePattern(p, t, i).steps.map((s) => N.rcNoteStepMod(s.byte2, s.byte3)) : Array.from({ length: N.NSTEPS }, (_, k) => N.rcDrumStepMod(drum?.[k] ?? 0));
    return {
      track, pattern, usedByDevice: firmwareProfile(this.firmwareId).circuitHacks,
      status: "partial: the layout of the CIRCUIT-HACKS release candidates (RC4), read from the builder code; not checked on a device",
      steps: mods.flatMap((m, k) => (m.frequency > 1 || m.mutate || m.dynamics ? [{ step: k + 1, ...m }] : [])),
      playOrder: N.readPlayOrder(p, t, i) ?? ("off" as const),
      arpeggiator: t < 4 ? arpOut(N.readArpSettings(p, t, i)) : null,
      chainRule: ruleOut(N.readPatternRule(p, t, i)),
    };
  }

  /** Sets a step's frequency (1–8), random-mutate (notes 0–7, drums 0–3) and dynamics (0–7), as one undoable edit. */
  setStepMods(id: string, track: TrackName, pattern: number, step: number, mods: N.StepModEdit): N.ChangedRange[] {
    const t = trackIndex(track), i = one("pattern", pattern, 8), s = one("step", step, 32);
    if (mods.dynamics !== undefined || mods.mutate !== undefined) this.releaseLayoutOnly("Dynamics and mutate");
    return this.edit(id, (p) => (t < 4 ? N.writeNoteStepMod(p, t, i, s, mods) : N.writeDrumStepMod(p, t - 4, i, s, mods)));
  }

  /** A pattern's own play order (fractal, deconstructed) or "off", as one undoable edit; an order sets the direction to forward. */
  setPlayOrder(id: string, track: TrackName, pattern: number, order: N.PlayOrder | "off"): N.ChangedRange[] {
    const t = trackIndex(track), i = one("pattern", pattern, 8);
    return this.edit(id, (p) => N.writePlayOrder(p, t, i, order === "off" ? null : order));
  }

  /**
   * Changes a note pattern's arpeggiator, as one undoable edit. rate null follows the pattern's sync
   * rate. spread, octaveEvery, groove and reset (0–3) can be set only while it is on.
   */
  setArpeggiator(id: string, track: NoteTrackName, pattern: number, edit: ArpIn): N.ChangedRange[] {
    const t = trackIndex(track), i = one("pattern", pattern, 8);
    if (t >= 4) throw new ServiceError(`${track} is a drum track: the arpeggiator is for Synth 1/2 and MIDI 1/2`);
    const { rate, ...rest } = edit;
    const index = rate === undefined || rate === null ? rate : SYNC_RATES.indexOf(rate);
    if (index === -1) throw new ServiceError(`rate is null or one of ${SYNC_RATES.join(", ")}`);
    return this.edit(id, (p) => N.writeArpeggiator(p, t, i, { ...rest, ...(index !== undefined ? { rate: index } : {}) }));
  }

  /** The release candidates' chain mode, each scene's flag and repeats, and why none can be written (or null). */
  getChainSettings(id: string) {
    const p = this.get(id).project, f = N.readChainFlags(p);
    return {
      status: "partial: the release candidates' per-pattern chain rules, read from the builder code; not checked on a device",
      blocked: N.chainRulesBlocked(p), chainMode: f.chainMode, scenes: f.scenes.map((s, e) => ({ scene: e + 1, ...s })),
    };
  }

  /** A pattern's chain rule (play it `times` times, then `then`, the next time `orElse`), or null for none; patterns 1–8. */
  setChainRule(id: string, track: TrackName, pattern: number, rule: ChainRuleIn | null): N.ChangedRange[] {
    this.releaseLayoutOnly("Chain rules");
    const t = trackIndex(track), i = one("pattern", pattern, 8);
    const r = rule && { times: rule.times, b: one("then", rule.then, 8), c: rule.orElse === null || rule.orElse === undefined ? null : one("orElse", rule.orElse, 8) };
    return this.edit(id, (p) => N.writeChainRule(p, t, i, r));
  }

  setChainMode(id: string, on: boolean): N.ChangedRange[] {
    this.releaseLayoutOnly("Chain mode");
    return this.edit(id, (p) => N.writeChainMode(p, !!on));
  }

  /** A scene's chain mode flag and how often (1–8) it plays before the next one. */
  setSceneChainSettings(id: string, scene: number, settings: { chainMode?: boolean; repeats?: number }): N.ChangedRange[] {
    const e = one("scene", scene, 16);
    this.releaseLayoutOnly("Scene chain settings");
    return this.edit(id, (p) => N.writeSceneChainSettings(p, e, settings));
  }

  /**
   * Clears a pattern as one undoable edit: every step empty (probability back to always) and every
   * automation lane without points. Its first/last step, rate and direction are kept.
   */
  clearPattern(id: string, track: TrackName, pattern: number): N.ChangedRange[] {
    const t = trackIndex(track), i = one("pattern", pattern, 8);
    return this.edit(id, (p) => N.clearPattern(p, t, i));
  }

  /**
   * Copies a pattern over another, as one undoable edit: steps, settings and automation lanes. The
   * tracks must be of the same kind (Synth 1/2, MIDI 1/2, or Drum 1–4), as lanes drive different things.
   */
  copyPattern(id: string, fromTrack: TrackName, fromPattern: number, toTrack: TrackName, toPattern: number): N.ChangedRange[] {
    const a = trackIndex(fromTrack), i = one("pattern", fromPattern, 8), b = trackIndex(toTrack), j = one("pattern", toPattern, 8);
    if (a === b && i === j) throw new ServiceError(`${fromTrack} pattern ${fromPattern} is already itself: choose another pattern to paste into`);
    if (N.trackKind(a) !== N.trackKind(b)) throw new ServiceError(`${fromTrack}'s patterns can only be copied to ${a < 2 ? "Synth 1 or 2" : a < 4 ? "MIDI 1 or 2" : "Drum 1–4"}, not ${toTrack}`);
    return this.edit(id, (p) => N.copyPattern(p, a, i, b, j));
  }

  /**
   * Duplicates a pattern on its own track, as one undoable edit: into `to` when given, otherwise
   * into the next empty pattern after it (no notes or hits and no automation), wrapping round 8 → 1.
   */
  duplicatePattern(id: string, track: TrackName, pattern: number, to?: number): { pattern: number; changed: N.ChangedRange[] } {
    const t = trackIndex(track), i = one("pattern", pattern, 8), p = this.get(id).project;
    let j: number | undefined;
    if (to !== undefined) j = one("to", to, 8);
    else {
      for (let k = 1; k < 8 && j === undefined; k++) if (N.patternIsEmpty(p, t, (i + k) % 8)) j = (i + k) % 8;
      if (j === undefined) throw new ServiceError(`${track} has no empty pattern to duplicate pattern ${pattern} into: clear one, or choose where to paste it`);
    }
    return { pattern: j + 1, changed: this.copyPattern(id, track, pattern, track, j + 1) };
  }

  /** The next empty pattern after `pattern` on `track` (1–8), where duplicatePattern would put it, or null. */
  nextEmptyPattern(id: string, track: TrackName, pattern: number): number | null {
    const t = trackIndex(track), i = one("pattern", pattern, 8), p = this.get(id).project;
    for (let k = 1; k < 8; k++) if (N.patternIsEmpty(p, t, (i + k) % 8)) return ((i + k) % 8) + 1;
    return null;
  }

  getScenes(id: string) {
    const p = this.get(id).project, c = N.readChains(p);
    const named = (chains: readonly N.Chain[]) => Object.fromEntries(chains.map((ch, t) => [TRACKS[t]!, { first: ch.first + 1, last: ch.last + 1 }]));
    return {
      note: "the order of tracks inside a scene is assumed (Synth 1, Synth 2, MIDI 1, MIDI 2, Drum 1–4), not confirmed on a device",
      sceneChain: { first: c.scenes.first + 1, last: c.scenes.last + 1 },
      currentChains: named(c.tracks),
      scenes: N.readScenes(p).map((s, e) => ({ scene: e + 1, saved: s.saved, chains: named(s.chains) })),
    };
  }

  setChain(id: string, target: "scenes" | TrackName, first: number, last: number): N.ChangedRange[] {
    const entry = target === "scenes" ? 0 : trackIndex(target) + 1, max = target === "scenes" ? 16 : 8;
    return this.edit(id, (p) => N.writeChain(p, entry, { first: one("first", first, max), last: one("last", last, max) }));
  }

  /** Sets the chains of the named tracks in a scene (others keep theirs) and marks it saved. */
  setScene(id: string, scene: number, chains: Partial<Record<TrackName, { first: number; last: number }>>): N.ChangedRange[] {
    const e = one("scene", scene, 16);
    return this.edit(id, (p) => {
      const cur = N.readScenes(p)[e]!.chains.map((c) => ({ ...c }));
      for (const [name, c] of Object.entries(chains)) {
        if (!c) continue;
        cur[trackIndex(name)] = { first: one(`${name} first`, c.first, 8), last: one(`${name} last`, c.last, 8) };
      }
      return N.writeScene(p, e, cur);
    });
  }

  diffVsOriginal(id: string): N.ChangedRange[] {
    const o = this.get(id);
    return N.changedRanges(o.original, o.project.bytes);
  }

  validate(id: string) {
    const p = this.get(id).project, problems: string[] = [];
    const fw = firmwareProfile(this.firmwareId);
    const notes: string[] = [];
    const t = N.readTrailer(p);
    const dropped = ([
      [t.extraLanes, "extra lanes: the stored sum does not match MIDI 1/2's patterns, so the device drops those lanes"],
      [t.sceneChains, "scene chains: the stored sum does not match the scenes, so the device drops those chains"],
      [t.macro2Lanes, "Macros 2 lanes: the stored sum does not match Synth 1/2's patterns, so the device drops those lanes"],
    ] as const).flatMap(([sum, what]) => (sum && !sum.sumMatches ? [`CIRCUIT-HACKS ${what}`] : []));
    for (const msg of dropped) {
      if (fw.circuitHacks) problems.push(msg);
      else notes.push(`${msg} (kept byte for byte; the ${fw.name} firmware does not read them)`);
    }
    if (fw.circuitHacks && N.readHacksMasterFx(p)) notes.push("CIRCUIT-HACKS Master FX knobs and compressor attack / release are stored; the preview's Master FX panel (Mixer) starts from them");
    const changed = this.diffVsOriginal(id).filter((r) => r.status !== "verified");
    for (const r of changed) problems.push(`changed a field that is not verified: ${r.field} at 0x${r.offset.toString(16)}`);
    const warnings = X.arrange(p).warnings;
    return { ok: problems.length === 0, problems, firmware: fw.id, firmwareNotes: notes, exportNotes: warnings };
  }

  /** Where user templates are kept. */
  private get templatesDir(): string { return this.paths.templates ?? join(dirname(this.paths.copies), "Templates"); }

  /** Projects created or saved by the app (the copies folder), for the library; empty when there are none yet. */
  listCopies(): ProjectListing[] {
    if (!existsSync(this.paths.copies)) return [];
    return this.listProjects(this.paths.copies).map((l) => ({ ...l, pack: "Copies" }));
  }

  /** The built-in Blank template, then the user's templates (valid .ncs files in the templates folder), by name. */
  listTemplates(): TemplateOut[] {
    const dir = this.templatesDir;
    const user = existsSync(dir)
      ? readdirSync(dir).filter((f) => /\.ncs$/i.test(f) && !f.startsWith(".")).sort().flatMap((f) => {
        const path = join(dir, f);
        try { if (!statSync(path).isFile() || N.projectProblem(new Uint8Array(readFileSync(path)))) return []; } catch { return []; }
        return [{ name: f.replace(/\.ncs$/i, ""), builtIn: false, path }];
      })
      : [];
    return [{ name: BLANK_TEMPLATE, builtIn: true, path: null }, ...user.filter((t) => t.name.toLowerCase() !== BLANK_TEMPLATE.toLowerCase())];
  }

  /**
   * Saves an open project, with its edits, as a user template `<name>.ncs` in the templates folder.
   * Never overwrites a template; "Blank" is the built-in one.
   */
  saveTemplate(id: string, name: string): { name: string; path: string } {
    const o = this.get(id), stem = fileStem(name, "a template name");
    if (stem.toLowerCase() === BLANK_TEMPLATE.toLowerCase()) throw new ServiceError(`"${BLANK_TEMPLATE}" is the built-in template; choose another name`);
    const dir = this.templatesDir, out = join(dir, `${stem}.ncs`);
    checkWritable(out, [dir]);
    if (existsSync(out)) throw new ServiceError(`a template named "${stem}" already exists`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(out, o.project.bytes, { flag: "wx" });
    return { name: stem, path: out };
  }

  /**
   * Makes a new project from a template (default: Blank) as a new file in the copies folder, and
   * opens it. `name` is the project's name (up to 32 plain characters) and its file name. Never
   * overwrites, and never writes to a card: the file is a copy, like Save a Copy.
   */
  newProject(template: string = BLANK_TEMPLATE, name?: string): { id: string; path: string } {
    let bytes: Uint8Array;
    if (template === BLANK_TEMPLATE) bytes = blankWithSounds();
    else {
      const t = this.listTemplates().find((x) => x.name === template && !x.builtIn);
      if (!t?.path) throw new ServiceError(`no template "${template}"; templates are ${this.listTemplates().map((x) => x.name).join(", ")}`);
      bytes = new Uint8Array(readFileSync(t.path));
    }
    const projectName = name ?? (template === BLANK_TEMPLATE ? "New project" : undefined);
    let project: N.Project;
    try {
      project = N.openProject(bytes);
      if (projectName !== undefined) project = N.writeSettings(project, { name: projectName });
    } catch (e) { throw new ServiceError((e as Error).message); }
    const stem = fileStem(projectName ?? template, "a project name");
    let out = join(this.paths.copies, `${stem}.ncs`);
    for (let n = 2; existsSync(out); n++) out = join(this.paths.copies, `${stem} (${n}).ncs`);
    checkWritable(out, [this.paths.copies]);
    mkdirSync(this.paths.copies, { recursive: true });
    writeFileSync(out, project.bytes, { flag: "wx" });
    return this.openProject(out);
  }

  /** Writes the project to a new file in the copies folder. Never overwrites. */
  saveCopy(id: string, fileName?: string): string {
    const o = this.get(id);
    const stem = (fileName ?? basename(o.path)).replace(/\.ncs$/i, "").replace(/[^\w .()+-]/g, "_");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const out = join(this.paths.copies, `${stem} ${stamp}.ncs`);
    checkWritable(out, [this.paths.copies]);
    if (existsSync(out)) throw new ServiceError(`${out} already exists`);
    mkdirSync(this.paths.copies, { recursive: true });
    writeFileSync(out, o.project.bytes, { flag: "wx" });
    this.noteSource(out, o.source);
    o.savedTo = out;
    return out;
  }

  /**
   * Saves in place. A project already in the copies folder is overwritten. Any other file (the card
   * copy, a card, one opened from elsewhere) is never written: the first save makes a copy named after
   * the project, and the open project becomes that copy, so later saves overwrite it.
   */
  save(id: string): { path: string; created: boolean } {
    const o = this.get(id);
    const inPlace = isInside(o.path, this.paths.copies);
    let out = o.path;
    if (!inPlace) {
      const name = N.readHeader(o.project).name.replace(/[^\w .()+-]/g, "_").replace(/^[. ]+/, "").trim();
      const stem = name || basename(o.path).replace(/\.ncs$/i, "");
      out = join(this.paths.copies, `${stem}.ncs`);
      for (let n = 2; existsSync(out); n++) out = join(this.paths.copies, `${stem} (${n}).ncs`);
    }
    checkWritable(out, [this.paths.copies]);
    mkdirSync(this.paths.copies, { recursive: true });
    if (inPlace) {
      if (existsSync(out) && !sameBytes(new Uint8Array(readFileSync(out)), o.disk)) {
        throw new ServiceError(`${basename(out)} changed on disk since it was opened; use Save a Copy so neither version is lost`);
      }
      // Written beside the file, then renamed over it: a crash leaves the old or the new, never half.
      const tmp = `${out}.saving`;
      rmSync(tmp, { force: true });
      writeFileSync(tmp, o.project.bytes, { flag: "wx" });
      renameSync(tmp, out);
    } else {
      writeFileSync(out, o.project.bytes, { flag: "wx" });
      this.noteSource(out, o.source);
      o.path = out;
    }
    o.disk = o.project.bytes.slice();
    o.savedTo = out;
    return { path: out, created: !inPlace };
  }

  /** One small file per copy, kept beside the copies folder so that holds only projects. */
  private sourceNote(copy: string): string { return join(dirname(this.paths.copies), "Copy sources", `${basename(copy)}.json`); }

  private noteSource(copy: string, source: string): void {
    // A copy of a copy with no known origin has nothing worth noting.
    if (isInside(source, this.paths.copies)) return;
    mkdirSync(dirname(this.sourceNote(copy)), { recursive: true });
    writeFileSync(this.sourceNote(copy), JSON.stringify({ source }));
  }

  private sourceOf(path: string): string {
    if (!isInside(path, this.paths.copies)) return path;
    try {
      const { source } = JSON.parse(readFileSync(this.sourceNote(path), "utf8")) as { source?: unknown };
      return typeof source === "string" ? source : path;
    } catch { return path; }
  }

  /**
   * Saves a sound report from the app's capture button: `report.json` (events, patches, settings)
   * and `audio.wav` (what was heard) in a new folder under exports/Reports. Never overwrites.
   */
  saveReport(report: string, wav: Uint8Array): { path: string } {
    if (typeof report !== "string" || report.length > 20_000_000) throw new ServiceError("not a report");
    try { JSON.parse(report); } catch { throw new ServiceError("the report is not valid JSON"); }
    if (!(wav instanceof Uint8Array) || wav.length < 44 || String.fromCharCode(...wav.slice(0, 4)) !== "RIFF") throw new ServiceError("not a WAV file");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const dir = join(this.paths.exports, "Reports", `Sound ${stamp}`);
    checkWritable(join(dir, "report.json"), [this.paths.exports]);
    if (existsSync(dir)) throw new ServiceError(`${dir} already exists`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "report.json"), report, { flag: "wx" });
    writeFileSync(join(dir, "audio.wav"), wav, { flag: "wx" });
    return { path: dir };
  }

  /** Writes the preview engine's render of the project as `<name> (preview).wav` in its exports folder. */
  saveAudio(id: string, wav: Uint8Array): { path: string } {
    const o = this.get(id);
    if (!(wav instanceof Uint8Array) || wav.length < 44 || String.fromCharCode(...wav.slice(0, 4)) !== "RIFF") throw new ServiceError("not a WAV file");
    const path = join(this.exportDir(o), `${basename(o.path).replace(/\.ncs$/i, "")} (preview).wav`);
    writeFileSync(path, wav);
    return { path };
  }

  private exportDir(o: Open): string {
    const dir = join(this.paths.exports, basename(o.path).replace(/\.ncs$/i, ""));
    checkWritable(join(dir, "x"), [this.paths.exports]);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  /** With CIRCUIT-HACKS chosen, its sequencer features play (and are exported) as the device would. */
  private arrange(o: Open, opts: X.ArrangeOptions): X.Arrangement {
    // The step mods play as the release candidates read them (the profile's builds, and what its editor writes).
    try { return X.arrange(o.project, { ...opts, hacks: firmwareProfile(this.firmwareId).circuitHacks, stepMods: firmwareProfile(this.firmwareId).build === "beta" ? "newest" : "rc" }); } catch (e) { throw new ServiceError((e as Error).message); }
  }

  /**
   * The project laid out in time, for playback (same as the exports use). `target` "live" uses the
   * play-along set's channels and kit keys instead of the Circuit's; otherwise `midi` sets them.
   */
  arrangement(id: string, opts: { source?: "scenes" | "current"; scene?: number; pattern?: number; repeats?: number; target?: "circuit" | "live"; midi?: MidiMapIn } = {}): X.Arrangement {
    const { target, midi, ...rest } = opts;
    return this.arrange(this.get(id), target === "live" ? { ...rest, channels: X.LIVE_PLAY_CHANNELS, drumNotes: X.LIVE_KIT_KEYS, automationCcs: false } : { ...rest, ...midiOptions(midi) });
  }

  /**
   * The project's pack (the folder above Sessions/): its 64 drum samples, and which sample each
   * drum plays (byte 0 of its drum record; checked against sample names on the factory pack).
   */
  packSamples(id: string): { pack: string | null; samples: { index: number; name: string; size: number }[]; drums: number[] } {
    const o = this.get(id);
    const drums = [0, 1, 2, 3].map((d) => o.project.bytes[N.DRUM_BLOCK + d * N.DRUM_RECORD] ?? 0);
    const pcm = this.pcmFolder(o);
    if (!pcm) return { pack: null, samples: [], drums };
    const samples = readdirSync(pcm).flatMap((f) => {
      const m = /^(\d\d)_(.+)\.wav$/i.exec(f);
      return m ? [{ index: Number(m[1]), name: m[2]!, size: statSync(join(pcm, f)).size }] : [];
    }).filter((x) => x.index < 64).sort((a, b) => a.index - b.index);
    return { pack: dirname(pcm), samples, drums };
  }

  /**
   * The project's own Synth 1 and Synth 2 patches (340 B each at 0x26D14, Novation's "Synth Patch
   * Format"), as edited in this session. Read-only: arrays of byte values for the preview engine.
   */
  /**
   * The project's sound settings for the built-in preview: reverb, delay, sends, FX bypass, the four
   * sidechains, track levels and pans, and the drum knobs (layout from the firmware's descriptors).
   */
  soundSettings(id: string): N.SoundSettings {
    const p = this.get(id).project;
    // The mod's drum knobs and side-chain sources only play with that firmware chosen.
    const hacks = firmwareProfile(this.firmwareId).circuitHacks ? N.readHacksSound(p) : null;
    return { ...N.readSound(p), ...(hacks ? { hacks } : {}) };
  }

  /**
   * What the project stores of CIRCUIT-HACKS' Master FX (knobs, compressor, bottom row), for the
   * preview. Read-only. Null with another firmware chosen; a null field means nothing is stored.
   */
  masterFxSettings(id: string) {
    if (!firmwareProfile(this.firmwareId).circuitHacks) return null;
    const p = this.get(id).project, block = N.readHacksMasterFx(p), row = N.readHacksFxSlots(p);
    return {
      knobs: block?.knobs ?? null, compressorAttack: block?.compressorAttack ?? null, compressorRelease: block?.compressorRelease ?? null,
      slots: row?.slots ?? null, gestureKnobs: row?.gestureKnobs ?? null,
    };
  }

  /**
   * Name, tempo, swing, scale and sound settings, with how far each reading is trusted. The scale
   * root transposes every note track as it plays (stored notes are relative to it).
   */
  settings(id: string) {
    const v = N.readSettings(this.get(id).project);
    return {
      ...v,
      scaleNames: N.SCALE_NAMES, noteNames: N.NOTE_NAMES,
      status: {
        tempo: "partial: reads as BPM", swing: "partial: percent, 50 = straight",
        scale: "partial: from the card's notes and the firmware notes; the root transposes playback",
        sound: "partial: firmware parameter descriptors; not yet loaded on a device after an edit",
      },
    };
  }

  /** Changes project settings (any subset). Fields are `partial` (see settings): edits go to copies only. */
  setSettings(id: string, e: N.SettingsEdit): N.ChangedRange[] {
    return this.edit(id, (p) => N.writeSettings(p, e));
  }

  private tables: ComponentsTables | null | undefined;

  /** Components' wavetables and LFO shapes for the Nova voice, or null when none are saved (read once). */
  novaTables(): ComponentsTables | null {
    if (this.tables === undefined) this.tables = loadComponentsTables(this.paths.components);
    return this.tables;
  }

  synthPatches(id: string): { synth1: number[]; synth2: number[] } {
    const b = this.get(id).project.bytes;
    const at = (s: number): number[] => Array.from(b.subarray(N.PATCH0 + s * N.PATCH_SIZE, N.PATCH0 + (s + 1) * N.PATCH_SIZE));
    return { synth1: at(0), synth2: at(1) };
  }

  /**
   * Synth 1 or 2's patch as values (by parameter id, see packages/patch format.ts), with how far
   * the patch layout is trusted (registry `patch.synthN`): `partial` until a device dump matches.
   */
  getPatch(id: string, synth: 1 | 2): PatchOut {
    const s = synthIndex(synth);
    const bytes = this.get(id).project.bytes.subarray(N.PATCH0 + s * N.PATCH_SIZE, N.PATCH0 + (s + 1) * N.PATCH_SIZE);
    const patch = P.parsePatch(bytes);
    const field = N.fieldById(N.SESSION_FIELDS, `patch.synth${s + 1}`);
    return { synth: (s + 1) as 1 | 2, name: patch.name, values: patch.values, problems: P.patchProblems(patch), status: field.status, evidence: field.evidence };
  }

  /**
   * MIDI 1 or 2's CIRCUIT-HACKS own-synth patch as the project saved it (pattern-settings blocks
   * 0xC6 / 0xCB / 0xC8), decoded into pages for a read-only view; null when the project has none.
   * The record layout is `partial` (registry OWN_SYNTH_FIELDS): shown, never edited.
   */
  getOwnSynth(id: string, track: 1 | 2): OwnSynthOut | null {
    const o = N.readProjectOwnSynth(this.get(id).project, midiIndex(track));
    if (!o) return null;
    const q = o.patch;
    return {
      track, engine: q.engine, engineName: P.OWN_ENGINE_NAMES[q.engine], name: q.name, recordState: q.state, projectSumOk: o.sumOk,
      extension: o.extension, fm8: o.fm8 ? o.fm8.state : null, pages: P.ownPatchPages(q, o.fm8),
      status: "partial", evidence: "CIRCUIT-HACKS builder code (circuit-hacks-rc tools/projsyn.py, mpatch.py, patchtool.py; docs/VOICES.md); not checked against a device save",
    };
  }

  /** These edits are written as the release builds read them; a beta or alpha would read them differently. */
  private releaseLayoutOnly(what: string): void {
    if (firmwareProfile(this.firmwareId).build === "beta") throw new ServiceError(`${what}: written in the release builds' layout, which a beta or alpha reads differently. Choose the CIRCUIT-HACKS release firmware to edit them.`);
  }

  /** CIRCUIT-HACKS' example patches that writeOwnSynth takes. */
  ownSynthExamples(): { id: string; name: string; engine: string }[] {
    const rc = firmwareProfile(this.firmwareId).build === "rc";
    return HACKS_PATCHES.filter((p) => !rc || p.engine !== "fm").map(({ id, name, engineName }) => ({ id, name, engine: engineName }));
  }

  /**
   * Writes an example patch as MIDI 1 or 2's CIRCUIT-HACKS own synth, as one undoable edit: only its
   * pattern-settings blocks (and the extra-lanes sum, when it matched). `partial`: saved to copies like any edit.
   */
  writeOwnSynth(id: string, track: 1 | 2, patchId: string): N.ChangedRange[] {
    const t = midiIndex(track);
    const patch = hacksPatch(patchId);
    if (!patch) throw new ServiceError(`no example patch "${patchId}"; ids are ${HACKS_PATCHES[0]!.id}–${HACKS_PATCHES.at(-1)!.id}`);
    if (patch.engine === "fm" && firmwareProfile(this.firmwareId).build === "rc") throw new ServiceError(`"${patch.name}" uses 8-operator FM, which only CIRCUIT-HACKS betas have`);
    return this.edit(id, (p) => N.writeOwnSynth(p, t, patch.pad, patch.fm8));
  }

  /** Removes MIDI 1 or 2's own synth from the project, as one undoable edit. */
  removeOwnSynth(id: string, track: 1 | 2): N.ChangedRange[] {
    const t = midiIndex(track);
    return this.edit(id, (p) => N.removeOwnSynth(p, t));
  }

  // ---------------------------------------------------------------- own-synth backup and restore
  // CIRCUIT-HACKS own-synth patches (docs/own-synth-backup.md). A backup only reads its folder and
  // writes one file in the exports folder; a restore writes a local pack copy only, as a plan first.

  /**
   * Backs up every own-synth patch under `folder` (a card copy, a pack, or a folder of projects) to a
   * new file in the exports folder. Nothing is written when there is none (`path` is null).
   */
  ownSynthBackup(folder: string) {
    const { backup, warnings } = this.card(() => collectOwnSynth(folder));
    const patches = backup.patches.map(ownBackupRow);
    if (!patches.length) return { path: null, patches, warnings };
    const dir = join(this.paths.exports, "Own synth");
    const stem = `${backup.from.replace(/[^\w .()+-]/g, "_")} ${backup.created.replace(/[:.]/g, "-").slice(0, 19)}`;
    checkWritable(join(dir, "x"), [this.paths.exports]);
    mkdirSync(dir, { recursive: true });
    let path = join(dir, `${stem}.ownsynth.json`);
    for (let n = 2; existsSync(path); n++) path = join(dir, `${stem} (${n}).ownsynth.json`);
    checkWritable(path, [this.paths.exports]);
    writeFileSync(path, P.serializeOwnBackup(backup), { flag: "wx" });
    return { path, patches, warnings };
  }

  private readOwnBackup(file: string): P.OwnBackup {
    if (!existsSync(file) || !statSync(file).isFile()) throw new ServiceError(`no file ${file}`);
    try { return P.parseOwnBackup(readFileSync(file, "utf8")); } catch (e) {
      if (e instanceof RangeError) throw new ServiceError(`${file}: ${e.message}`);
      throw e;
    }
  }

  /** The patches an own-synth backup file holds, with the index restore and load take. Read-only. */
  ownSynthBackupList(file: string) {
    const b = this.readOwnBackup(file);
    return { created: b.created, from: b.from, patches: b.patches.map(ownBackupRow) };
  }

  /** Writes patch `entry` of a backup into the project as MIDI 1 or 2's own synth, as one undoable edit. */
  loadOwnSynthBackup(id: string, track: 1 | 2, file: string, entry: number): N.ChangedRange[] {
    const t = midiIndex(track);
    const e = this.readOwnBackup(file).patches[entry];
    if (!e) throw new ServiceError(`the backup has no patch ${entry}`);
    return this.edit(id, (p) => N.writeOwnSynth(p, t, e.pad, e.fm8));
  }

  private ownRestore(env: C.CardEnv, file: string, pack: string, opts: OwnRestoreOptions) {
    const backup = this.readOwnBackup(file);
    const place = C.resolvePlace(pack, env);
    if (place.kind !== "local") throw new ServiceError(`own-synth patches are restored only into a local pack copy (${env.packs ?? "none set up"}), never onto a card: copy the pack there first (copy_pack_local)`);
    const { ops, slots, warnings } = ownRestoreOps(backup, place.packDir, opts);
    return { place, ops, plan: { ...C.makePlan("restore-own-synth", place, ops, env, warnings), slots } };
  }

  /**
   * What restoring a backup into the local pack copy `pack` would do: each slot (written, replaced,
   * unchanged or skipped, and why), the bank files written and backed up, and the token. Reads only.
   */
  ownSynthRestorePlan(file: string, pack: string, opts: OwnRestoreOptions = {}) {
    return this.card((env) => this.ownRestore(env, file, pack, opts).plan);
  }

  /** Restores as planned. Needs `{ confirm: true, token }` from ownSynthRestorePlan. */
  ownSynthRestore(file: string, pack: string, opts: OwnRestoreOptions & { confirm: true; token: string }): C.Done {
    const token = ProjectService.confirmed(opts);
    return this.card((env) => {
      const w = this.ownRestore(env, file, pack, opts);
      if (!w.ops.length) throw new ServiceError("nothing to restore: no slot would change (see the plan)");
      return C.commit(w.place, w.ops, w.plan, token, env);
    });
  }

  /** MIDI 1 and MIDI 2's own-synth records as the project stores them, for the preview. Read-only. */
  ownSynthRecords(id: string): ({ pad: number[]; fm8: number[] | null } | null)[] {
    const p = this.get(id).project;
    return ([0, 1] as const).map((t) => {
      const o = N.readProjectOwnSynth(p, t);
      return o ? { pad: Array.from(o.pad), fm8: o.fm8Raw ? Array.from(o.fm8Raw) : null } : null;
    });
  }

  /**
   * Changes parameters (and optionally the name) of Synth 1 or 2's patch, as one undoable edit.
   * Only the changed bytes are written. Patch fields are `partial` (see getPatch): edits go to copies.
   */
  setPatchParams(id: string, synth: 1 | 2, changes: Readonly<Record<string, number>>, name?: string): N.ChangedRange[] {
    const s = synthIndex(synth);
    return this.edit(id, (p) => {
      const base = p.bytes.subarray(N.PATCH0 + s * N.PATCH_SIZE, N.PATCH0 + (s + 1) * N.PATCH_SIZE);
      let next: Uint8Array;
      try { next = P.editPatchBytes(base, changes, name); } catch (e) { throw new RangeError((e as Error).message); }
      return N.writePatch(p, s, next);
    });
  }

  /** Copies a pack patch into Synth 1 or 2, as one undoable edit (the pack file is never written). */
  loadPackPatch(id: string, synth: 1 | 2, bank: number, record: number): N.ChangedRange[] {
    const s = synthIndex(synth);
    const bytes = Uint8Array.from(this.packPatch(id, bank, record));
    return this.edit(id, (p) => N.writePatch(p, s, N.keepHacksPatchBytes(p, s, bytes)));
  }

  /**
   * Exports Synth 1 or 2's patch as a single-patch .syx file (one "Replace current patch"
   * message for Synth 1, Novation's portable format) in the project's exports folder. Never
   * overwrites. Writing a file only: nothing is sent to a device.
   */
  exportPatchSyx(id: string, synth: 1 | 2): { path: string } {
    const s = synthIndex(synth);
    const o = this.get(id);
    const bytes = o.project.bytes.slice(N.PATCH0 + s * N.PATCH_SIZE, N.PATCH0 + (s + 1) * N.PATCH_SIZE);
    const name = (P.patchName(bytes) || "Unnamed").replace(/[^\w .()+-]/g, "_");
    const dir = this.exportDir(o);
    let path = join(dir, `Synth ${s + 1} - ${name}.syx`);
    for (let n = 2; existsSync(path); n++) path = join(dir, `Synth ${s + 1} - ${name} (${n}).syx`);
    checkWritable(path, [this.paths.exports]);
    writeFileSync(path, P.replaceCurrentPatchMessage(bytes, 0), { flag: "wx" });
    return { path };
  }

  /** The WAV file of sample `index` (0–63) of the project's pack. Read-only. */
  sampleData(id: string, index: number): Uint8Array {
    if (!Number.isInteger(index) || index < 0 || index > 63) throw new ServiceError(`sample must be 0–63, got ${index}`);
    const pcm = this.pcmFolder(this.get(id));
    if (!pcm) throw new ServiceError("this project is not inside a pack (Tracks/NN_Pack/Sessions/), so it has no samples");
    const prefix = String(index).padStart(2, "0") + "_";
    const f = readdirSync(pcm).find((x) => x.startsWith(prefix) && /\.wav$/i.test(x));
    if (!f) throw new ServiceError(`the pack has no sample ${index}`);
    return new Uint8Array(readFileSync(join(pcm, f)));
  }

  /**
   * The synth patch banks of the project's pack (Patches/NN_PATCHBANK.cpb): names and categories.
   * `ownSynthData` marks records that also hold a CIRCUIT-HACKS MIDI 1/2 patch (CTM1). Read-only.
   */
  packPatches(id: string): { pack: string | null; banks: PackBankOut[] } {
    const dir = this.patchesFolder(this.get(id));
    if (!dir) return { pack: null, banks: [] };
    const banks = readdirSync(dir).flatMap((f) => {
      const m = /^(\d\d)_.*\.cpb$/i.exec(f);
      if (!m) return [];
      const records = P.readBank(new Uint8Array(readFileSync(join(dir, f))));
      return [{
        bank: Number(m[1]), file: f,
        patches: records.map((r) => ({
          record: r.index, name: r.name, category: P.CATEGORIES[r.patch[16] ?? 0] ?? "None", ownSynthData: r.padding === "ctm1",
        })),
      }];
    }).sort((a, b) => a.bank - b.bank);
    return { pack: dirname(dir), banks };
  }

  /** One pack patch's 340 bytes, for auditioning. Read-only. */
  packPatch(id: string, bank: number, record: number): number[] {
    const dir = this.patchesFolder(this.get(id));
    if (!dir) throw new ServiceError("this project is not inside a pack (Tracks/NN_Pack/Sessions/), so it has no patch banks");
    const prefix = String(bank).padStart(2, "0") + "_";
    const f = readdirSync(dir).find((x) => x.startsWith(prefix) && /\.cpb$/i.test(x));
    if (!f) throw new ServiceError(`the pack has no patch bank ${bank}`);
    const r = P.readBank(new Uint8Array(readFileSync(join(dir, f))))[record];
    if (!r) throw new ServiceError(`bank ${bank} has no patch ${record}`);
    return Array.from(r.patch);
  }

  private patchesFolder(o: Open): string | null {
    const sessions = dirname(o.source);
    if (basename(sessions).toLowerCase() !== "sessions") return null;
    const dir = join(dirname(sessions), "Patches");
    return existsSync(dir) && statSync(dir).isDirectory() ? dir : null;
  }

  private pcmFolder(o: Open): string | null {
    const sessions = dirname(o.source);
    if (basename(sessions).toLowerCase() !== "sessions") return null;
    const pcm = join(dirname(sessions), "PCM");
    return existsSync(pcm) && statSync(pcm).isDirectory() ? pcm : null;
  }

  /** The automation lanes of one pattern that hold any value, with what each lane drives. */
  getAutomation(id: string, track: TrackName, pattern: number) {
    const p = this.get(id).project, t = trackIndex(track), i = one("pattern", pattern, 8);
    const m = t < 4 ? N.readNotePattern(p, t, i) : N.readDrumPattern(p, t - 4, i);
    const kind: N.LaneKind = t < 2 ? "synth" : t < 4 ? "midi" : "drum";
    const lanes = m.lanes.flatMap((lane, k) => {
      if (lane.every((v) => v === 0xff)) return [];
      return [{ ...N.laneInfo(kind, k + 1), points: Array.from(lane, (v) => (v === 0xff ? null : v)) }];
    });
    const names = m.lanes.map((_, k) => N.laneInfo(kind, k + 1).name);
    return { track, pattern, settings: settingsOut(m.settings), lanes, laneCount: m.lanes.length, names, evidence: N.LANE_EVIDENCE, pointsPerStep: 6 };
  }

  /**
   * Sets points of one automation lane (lane 1–12 for Synth and MIDI tracks, 1–8 for drums). Each
   * point is a step (1–32), a sixth of that step (1–6, default 1), and a value 0–127 or null to
   * remove it. With `clear`, the lane is emptied first, so `points` becomes the whole lane.
   */
  setAutomation(id: string, track: TrackName, pattern: number, lane: number, points: readonly AutomationPointIn[], opts: { clear?: boolean } = {}): N.ChangedRange[] {
    const t = trackIndex(track), i = one("pattern", pattern, 8), k = one("lane", lane, t < 4 ? N.NLANES : N.DLANES);
    return this.edit(id, (p) => {
      const m = t < 4 ? N.readNotePattern(p, t, i) : N.readDrumPattern(p, t - 4, i);
      const cur: (number | null)[] = opts.clear ? new Array<number | null>(N.LANE).fill(null) : Array.from(m.lanes[k]!, (v) => (v === 0xff ? null : v));
      for (const pt of points) {
        const at = one("step", pt.step, 32) * 6 + one("micro-step", pt.micro ?? 1, 6);
        if (pt.value !== null && (!Number.isInteger(pt.value) || pt.value < 0 || pt.value > 127)) throw new ServiceError(`step ${pt.step}: a lane value is 0–127 or null, got ${pt.value}`);
        cur[at] = pt.value;
      }
      return N.writeLane(p, t, i, k, cur);
    });
  }

  private link(): LiveLink {
    this.liveLink ??= new LiveLink(this.liveOptions);
    return this.liveLink;
  }

  /** The project as Live plays it: the play-along set's channels and kit keys, no Circuit CCs. */
  private liveArrangement(id: string): X.Arrangement {
    return this.arrange(this.get(id), { channels: X.LIVE_PLAY_CHANNELS, drumNotes: X.LIVE_KIT_KEYS, automationCcs: false });
  }

  private liveChanged(id: string): void {
    if (this.liveLink?.following === id) this.liveLink.changed(id, () => this.liveArrangement(id));
  }

  /** Where the Live link stands: off, connected, Live not running, Producer Pal not found, or an error. */
  liveStatus(): LinkStatus {
    return this.link().status();
  }

  /**
   * Turns the Live link on for a project (pushes all its Session clips into the running Live set
   * through Producer Pal, then the clips each edit changes, debounced) or off. Resolves to the
   * link's status; when Live or Producer Pal is not there, the status says so and nothing else happens.
   */
  async setLiveLink(id: string, on: boolean): Promise<LinkStatus> {
    if (!on) return this.link().stop();
    this.get(id);
    return this.link().start(id, () => this.liveArrangement(id));
  }

  /** Pushes every Session clip of a project into the running Live set once (the link may be off). */
  async pushToLive(id: string): Promise<LinkStatus> {
    this.get(id);
    return this.link().pushAll(() => this.liveArrangement(id));
  }

  /** Writes the arrangement as a multitrack MIDI file; `midi` sets each track's channel and the drum notes. */
  exportMidi(id: string, opts: { source?: "scenes" | "current"; repeats?: number; midi?: MidiMapIn } = {}): { path: string; notes: string[] } {
    const { midi, ...rest } = opts;
    const o = this.get(id), a = this.arrange(o, { ...rest, ...midiOptions(midi) });
    const path = join(this.exportDir(o), `${basename(o.path).replace(/\.ncs$/i, "")}.mid`);
    writeFileSync(path, X.writeSmf(a));
    return { path, notes: a.warnings };
  }

  /**
   * Writes a Live set. `midi` sets the tracks' channels (and, with instruments "none", the drum
   * notes; Live's kit keeps its own keys). The play-along set keeps its fixed channels.
   */
  exportAls(id: string, opts: { source?: "scenes" | "current"; repeats?: number; arrangement?: boolean; instruments?: "live" | "none"; liveApp?: string; midi?: MidiMapIn } = {}): { path: string; notes: string[]; playAlong?: string } {
    const { midi, ...rest } = opts;
    const o = this.get(id), a = this.arrange(o, { ...rest, ...midiOptions(midi) });
    this.live ??= X.loadLiveTemplates(opts.liveApp);
    const stem = join(this.exportDir(o), basename(o.path).replace(/\.ncs$/i, ""));
    const path = `${stem}.als`, playAlong = `${stem} (play-along).als`;
    const write = (file: string, listen: boolean): void => {
      let bytes: Uint8Array;
      try { bytes = X.writeAls(a, this.live!, { arrangement: opts.arrangement ?? true, instruments: opts.instruments ?? "live", listen }); } catch (e) { throw new ServiceError((e as Error).message); }
      writeFileSync(file, bytes);
    };
    write(path, false);
    // The play-along set is for the app's Live target, which only makes sense with Live's instruments.
    if ((opts.instruments ?? "live") === "live") write(playAlong, true);
    return (opts.instruments ?? "live") === "live" ? { path, notes: a.warnings, playAlong } : { path, notes: a.warnings };
  }

  // ---------------------------------------------------------------- SD card and pack writes (P5)
  // Every write is a plan first (read-only) and then the write, which needs confirm: true and the
  // plan's token. The safety steps are in card.ts.

  private cardEnv(): C.CardEnv {
    const { volumes, cardBackups } = this.paths;
    if (!volumes || !cardBackups) throw new ServiceError("card access is not set up here (no volumes root or backups folder)");
    const probe = this.cardOpts.volumeProbe ?? (resolve(volumes) === "/Volumes" ? C.diskutilProbe : C.testRootProbe);
    const after = this.cardOpts.afterCardWrite;
    return { volumes, backups: cardBackups, ...(this.paths.packs ? { packs: this.paths.packs } : {}), probe, ...(after ? { afterWrite: after } : {}) };
  }

  /** Runs card code, turning its refusals into service errors (shown to the user as they are). */
  private card<T>(f: (env: C.CardEnv) => T): T {
    try { return f(this.cardEnv()); } catch (e) {
      if (e instanceof C.CardError || e instanceof AudioFormatError) throw new ServiceError(e.message);
      throw e;
    }
  }

  private static confirmed(opts: { confirm?: unknown; token?: unknown } | undefined): string {
    if (opts?.confirm !== true) throw new ServiceError("writing to a card or pack needs confirm: true (make the plan first and check it)");
    if (typeof opts.token !== "string" || !opts.token) throw new ServiceError("writing needs the token of the plan you checked");
    return opts.token;
  }

  /** The cards mounted now (volumes with a Tracks folder), with their packs, and local pack copies. */
  cards() {
    return this.card((env) => {
      const pack = (dir: string, folder: string) => {
        const m = /^(\d\d)_/.exec(folder);
        let writable = true, why: string | null = null;
        try { C.resolvePlace(dir, env); } catch (e) { writable = false; why = (e as Error).message; }
        return { index: m ? Number(m[1]) : -1, folder, path: dir, writable, why };
      };
      const packsIn = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => /^\d\d_/.test(f) && statSync(join(dir, f)).isDirectory()).sort().map((f) => pack(join(dir, f), f)) : []);
      return {
        volumesRoot: env.volumes,
        cards: C.listCardVolumes(env).map((v) => ({ name: v.name, path: v.path, removable: v.info.removable, fsType: v.info.fsType, note: v.info.note, packs: packsIn(join(v.path, "Tracks")) })),
        localPacks: env.packs ? { folder: env.packs, packs: packsIn(env.packs) } : null,
      };
    });
  }

  /** One pack's project slots and samples, by NN_ prefix (names from the file names; nothing is opened). */
  cardSlots(pack: string) {
    return this.card(() => {
      const list = (sub: string, ext: RegExp) => {
        const dir = join(pack, sub);
        if (!existsSync(dir)) return [];
        return readdirSync(dir).flatMap((f) => {
          const m = /^(\d\d)_(.*)$/.exec(f);
          return m && ext.test(f) ? [{ slot: Number(m[1]), file: f, name: m[2]!.replace(ext, ""), size: statSync(join(dir, f)).size }] : [];
        }).sort((a, b) => a.slot - b.slot);
      };
      const samples = list("PCM", /\.wav$/i);
      const words = samples.reduce((a, s) => a + sampleWords(Math.max(0, s.size - 44)), 0);
      return { pack, sessions: list("Sessions", /\.ncs$/i), samples, sampleMemory: { words, limit: PACK_SAMPLE_WORDS, seconds: words / SAMPLE_RATE } };
    });
  }

  /** The copy last saved from this project, and whether it still holds the project as it is now. */
  lastCopy(id: string): { path: string; current: boolean } | null {
    const o = this.get(id);
    if (!o.savedTo || !existsSync(o.savedTo)) return null;
    const b = new Uint8Array(readFileSync(o.savedTo));
    return { path: o.savedTo, current: b.length === o.project.bytes.length && b.every((x, i) => x === o.project.bytes[i]) };
  }

  private projectWrite(env: C.CardEnv, source: string, pack: string, slot: number) {
    if (!/\.ncs$/i.test(source)) throw new ServiceError(`${source} is not an .ncs file`);
    if (!existsSync(source)) throw new ServiceError(`no file ${source}`);
    const bytes = new Uint8Array(readFileSync(source));
    const problem = N.projectProblem(bytes);
    if (problem) throw new ServiceError(`${source} is not a Circuit Tracks project (${problem}); nothing was planned`);
    let name: string;
    try { name = N.readHeader(N.openProject(bytes)).name; } catch (e) { throw new ServiceError(`${source} does not open as a project: ${(e as Error).message}`); }
    const place = C.resolvePlace(pack, env);
    const { ops, warnings, file } = C.slotOps(place, "Sessions", slot, C.cardName(name, C.PROJECT_NAME_MAX, "Project"), ".ncs", bytes);
    const plan = C.makePlan("write-project", place, ops, env, warnings);
    return { place, ops, plan: { ...plan, source: { path: resolve(source), name, size: bytes.length }, file, slot } };
  }

  /**
   * What writing the project file `source` (a saved copy) into slot `slot` (0–63, the NN_ prefix) of
   * the pack folder `pack` would do: the file written, what is backed up and removed, warnings, and
   * the token the write needs. Reads only.
   */
  cardWritePlan(source: string, pack: string, slot: number) {
    return this.card((env) => this.projectWrite(env, source, pack, slot).plan);
  }

  /** Writes the project as planned. Needs `{ confirm: true, token }` from cardWritePlan. */
  cardWrite(source: string, pack: string, slot: number, opts: { confirm: true; token: string }): C.Done {
    const token = ProjectService.confirmed(opts);
    return this.card((env) => { const w = this.projectWrite(env, source, pack, slot); return C.commit(w.place, w.ops, w.plan, token, env); });
  }

  private sampleWrite(env: C.CardEnv, pack: string, slot: number, audio: string, name?: string) {
    if (!existsSync(audio) || !statSync(audio).isFile()) throw new ServiceError(`no audio file ${audio}`);
    const conv = convertSample(new Uint8Array(readFileSync(audio)));
    const place = C.resolvePlace(pack, env);
    const stem = basename(audio).replace(/\.(wav|wave|aif|aiff|aifc)$/i, "");
    const { ops, warnings, file } = C.slotOps(place, "PCM", slot, C.cardName(name ?? stem, C.SAMPLE_NAME_MAX, "Sample"), ".wav", conv.wav);
    // The pack's sample memory, counted as the stock loader does (audio.ts).
    const others = this.cardSlots(place.packDir).samples.filter((s) => s.slot !== slot);
    const used = others.reduce((a, s) => a + sampleWords(Math.max(0, s.size - 44)), 0);
    const after = used + sampleWords(conv.dataBytes);
    if (after > PACK_SAMPLE_WORDS) {
      throw new ServiceError(`the pack's sample memory would overflow: ${(after / SAMPLE_RATE).toFixed(1)} s of ${(PACK_SAMPLE_WORDS / SAMPLE_RATE).toFixed(1)} s (the device reports "Sample Memory Exceeded"). Shorten the sample or free another slot.`);
    }
    if (conv.clipped) warnings.push(`${conv.clipped} samples clipped at full scale after conversion`);
    const plan = C.makePlan("import-sample", place, ops, env, warnings);
    return {
      place, ops,
      plan: {
        ...plan, file, slot,
        source: { path: resolve(audio), ...conv.input },
        conversion: { steps: conv.steps, frames: conv.frames, seconds: conv.seconds, format: "WAV, PCM 16-bit, mono, 48 000 Hz", clipped: conv.clipped },
        sampleMemory: { wordsBefore: used, wordsAfter: after, limit: PACK_SAMPLE_WORDS, secondsAfter: after / SAMPLE_RATE, secondsLimit: PACK_SAMPLE_WORDS / SAMPLE_RATE },
      },
    };
  }

  /**
   * What importing the WAV/AIFF file `audio` into sample slot `slot` (0–63) of `pack` would do:
   * the conversion (to 48 kHz 16-bit mono), the pack's sample memory after it, the file written and
   * what is backed up. `pack` is a card pack or a local pack copy. Reads only.
   */
  sampleImportPlan(pack: string, slot: number, audio: string, opts: { name?: string } = {}) {
    return this.card((env) => this.sampleWrite(env, pack, slot, audio, opts.name).plan);
  }

  /** Imports the sample as planned. Needs `{ confirm: true, token }` from sampleImportPlan. */
  sampleImport(pack: string, slot: number, audio: string, opts: { name?: string; confirm: true; token: string }): C.Done {
    const token = ProjectService.confirmed(opts);
    return this.card((env) => { const w = this.sampleWrite(env, pack, slot, audio, opts.name); return C.commit(w.place, w.ops, w.plan, token, env); });
  }

  /** The backup sets, newest first: what each write replaced and what it wrote. */
  cardBackups() {
    return this.card((env) => C.listBackups(env).map((m) => ({ id: m.id, folder: m.folder, created: m.created, action: m.action, place: m.place, complete: m.complete, files: m.entries.map((e) => e.rel), written: m.written.map((w) => w.rel), removed: m.removed })));
  }

  private restoreWrite(env: C.CardEnv, backup: string) {
    const m = C.readManifest(env, backup);
    const place = C.manifestPlace(env, m);
    const { ops, warnings } = C.restoreOps(env, m, place);
    if (!ops.length) throw new ServiceError(`backup ${backup}: nothing to restore`);
    return { place, ops, plan: { ...C.makePlan("restore", place, ops, env, warnings), backup: m.id } };
  }

  /** What restoring backup set `backup` would do (its card must be mounted). Reads only. */
  cardRestorePlan(backup: string) {
    return this.card((env) => this.restoreWrite(env, backup).plan);
  }

  /** Puts a backup set's files back (backing up the current ones first). Needs `{ confirm: true, token }`. */
  cardRestore(backup: string, opts: { confirm: true; token: string }): C.Done {
    const token = ProjectService.confirmed(opts);
    return this.card((env) => { const w = this.restoreWrite(env, backup); return C.commit(w.place, w.ops, w.plan, token, env); });
  }

  /** Whether samples can be imported into a pack folder: on a card, a local copy, or neither (and why). */
  packPlace(pack: string): { kind: "card" | "local" | null; label: string; why: string | null } {
    return this.card((env) => {
      try { const p = C.resolvePlace(pack, env); return { kind: p.kind, label: p.label, why: null }; } catch (e) {
        if (e instanceof C.CardError) return { kind: null, label: "", why: e.message };
        throw e;
      }
    });
  }

  /**
   * Copies a pack folder (e.g. from the read-only card copy, or a card) into the local packs folder,
   * so samples can be imported without a card. Never overwrites; dot files are skipped.
   * Returns the copy, and the copied path of the open project `id`'s file when it is in that pack.
   */
  copyPackLocal(pack: string, id?: string): { path: string; project: string | null } {
    const root = this.paths.packs;
    if (!root) throw new ServiceError("no local packs folder is set up");
    const src = resolve(pack), folder = basename(src);
    if (!/^\d\d_./.test(folder) || !existsSync(src) || !statSync(src).isDirectory()) throw new ServiceError(`${pack} is not a pack folder (NN_Name)`);
    const dest = join(root, folder);
    checkWritable(join(dest, "x"), [root]);
    if (existsSync(dest)) throw new ServiceError(`${dest} already exists`);
    const copy = (from: string, to: string): void => {
      mkdirSync(to, { recursive: true });
      for (const n of readdirSync(from)) {
        if (n.startsWith(".")) continue;
        const f = join(from, n), t = join(to, n);
        if (statSync(f).isDirectory()) copy(f, t); else writeFileSync(t, readFileSync(f), { flag: "wx" });
      }
    };
    copy(src, dest);
    const o = id ? this.get(id) : null;
    const project = o && isInside(o.source, src) ? join(dest, relative(src, o.source)) : null;
    return { path: dest, project };
  }

  fields(id: string, field?: string) {
    const p = this.get(id).project;
    const list = field ? N.SESSION_FIELDS.filter((f) => f.id === field) : N.SESSION_FIELDS;
    if (field && !list.length) throw new ServiceError(`no field "${field}"; fields are ${N.SESSION_FIELDS.map((f) => f.id).join(", ")}`);
    return list.map((f) => ({
      ...f,
      ...(f.size <= 64 ? { hex: Array.from(p.bytes.slice(f.offset, f.offset + f.size), (b) => b.toString(16).padStart(2, "0")).join(" ") } : {}),
    }));
  }
}
