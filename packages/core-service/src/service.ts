// The project service: open projects, read them, edit them with undo, and write copies and
// exports. The MCP server uses it directly; the desktop app will use it from Electron's main process.
// Numbers facing people and tools are 1-based (steps 1–32, patterns 1–8, scenes 1–16), as on the device.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import * as N from "@circuit-desk/ncs";
import * as X from "@circuit-desk/export";
import * as P from "@circuit-desk/patch";
import { checkWritable, defaultPaths, isInside, type DeskPaths } from "./paths.ts";
import { DEFAULT_FIRMWARE, FIRMWARES, firmwareProfile, type FirmwareId, type FirmwareProfile } from "./firmware.ts";
import { loadComponentsTables, type ComponentsTables } from "./components-tables.ts";
import * as C from "./card.ts";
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

export interface NoteOut { note: number; velocity: number; gate: number; micro: number }
export interface NoteStepOut { step: number; probability: number; notes: NoteOut[] }
export interface DrumStepOut { step: number; velocity: number; probability: number; sampleFlip: number | null; microSteps: number[] }
export interface PatternSettingsOut { firstStep: number; lastStep: number; syncRate: SyncRate; direction: Direction }

export interface NoteStepIn { step: number; notes: NoteOut[]; probability?: number }
/** One automation point: step 1–32, sixth of the step 1–6 (default 1), value 0–127 or null to remove. */
export interface AutomationPointIn { step: number; micro?: number; value: number | null }
export interface DrumStepIn { step: number; velocity: number; probability?: number; microSteps?: number[] }

interface Open {
  id: string;
  path: string;
  original: Uint8Array;
  project: N.Project;
  undo: N.Project[];
  redo: N.Project[];
  savedTo: string | null;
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

export class ProjectService {
  readonly paths: DeskPaths;
  private readonly open = new Map<string, Open>();
  private nextId = 1;
  private live: X.LiveTemplates | null = null;

  private firmwareId: FirmwareId = DEFAULT_FIRMWARE;

  private readonly cardOpts: { volumeProbe?: C.VolumeProbe; afterCardWrite?: (path: string) => void };

  /** `volumeProbe` says whether a mounted volume is removable media; `afterCardWrite` is a test hook (card.ts). */
  constructor(paths: DeskPaths = defaultPaths(), opts: { volumeProbe?: C.VolumeProbe; afterCardWrite?: (path: string) => void } = {}) { this.paths = paths; this.cardOpts = opts; }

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
    this.open.set(id, { id, path: abs, original: project.bytes.slice(), project, undo: [], redo: [], savedTo: null });
    return { id, path: abs };
  }

  closeProject(id: string): void { this.get(id); this.open.delete(id); }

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
    if (changed.length) this.apply(o, next);
    return changed;
  }

  undo(id: string): boolean {
    const o = this.get(id), prev = o.undo.pop();
    if (!prev) return false;
    o.redo.push(o.project); o.project = prev; return true;
  }

  redo(id: string): boolean {
    const o = this.get(id), next = o.redo.pop();
    if (!next) return false;
    o.undo.push(o.project); o.project = next; return true;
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
        usedByDevice: firmwareProfile(this.firmwareId).circuitHacks,
      },
      firmware: this.firmwareId,
      edits: o.undo.length, canRedo: o.redo.length > 0,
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
      return t < 4 ? N.writeNotePattern(p, t, i, m as N.NotePattern) : N.writeDrumPattern(p, t - 4, i, m as N.DrumPattern);
    });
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
    if (t.extraLanes && !t.extraLanes.sumMatches) {
      const msg = "CIRCUIT-HACKS extra lanes: the stored sum does not match MIDI 1/2's patterns, so the device drops those lanes";
      if (fw.circuitHacks) problems.push(msg);
      else notes.push(`${msg} (kept byte for byte; the ${fw.name} firmware does not read them)`);
    }
    const changed = this.diffVsOriginal(id).filter((r) => r.status !== "verified");
    for (const r of changed) problems.push(`changed a field that is not verified: ${r.field} at 0x${r.offset.toString(16)}`);
    const warnings = X.arrange(p).warnings;
    return { ok: problems.length === 0, problems, firmware: fw.id, firmwareNotes: notes, exportNotes: warnings };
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
    o.savedTo = out;
    return out;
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

  private arrange(o: Open, opts: X.ArrangeOptions): X.Arrangement {
    try { return X.arrange(o.project, opts); } catch (e) { throw new ServiceError((e as Error).message); }
  }

  /**
   * The project laid out in time, for playback (same as the exports use). `target` "live" uses the
   * play-along set's channels and kit keys instead of the Circuit's.
   */
  arrangement(id: string, opts: { source?: "scenes" | "current"; scene?: number; pattern?: number; repeats?: number; target?: "circuit" | "live" } = {}): X.Arrangement {
    const { target, ...rest } = opts;
    return this.arrange(this.get(id), target === "live" ? { ...rest, channels: X.LIVE_PLAY_CHANNELS, drumNotes: X.LIVE_KIT_KEYS, automationCcs: false } : rest);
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
    return N.readSound(this.get(id).project);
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
    return this.edit(id, (p) => N.writePatch(p, s, bytes));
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
    const sessions = dirname(o.path);
    if (basename(sessions).toLowerCase() !== "sessions") return null;
    const dir = join(dirname(sessions), "Patches");
    return existsSync(dir) && statSync(dir).isDirectory() ? dir : null;
  }

  private pcmFolder(o: Open): string | null {
    const sessions = dirname(o.path);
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

  exportMidi(id: string, opts: { source?: "scenes" | "current"; repeats?: number } = {}): { path: string; notes: string[] } {
    const o = this.get(id), a = this.arrange(o, opts);
    const path = join(this.exportDir(o), `${basename(o.path).replace(/\.ncs$/i, "")}.mid`);
    writeFileSync(path, X.writeSmf(a));
    return { path, notes: a.warnings };
  }

  exportAls(id: string, opts: { source?: "scenes" | "current"; repeats?: number; arrangement?: boolean; instruments?: "live" | "none"; liveApp?: string } = {}): { path: string; notes: string[]; playAlong?: string } {
    const o = this.get(id), a = this.arrange(o, opts);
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
    const project = o && isInside(o.path, src) ? join(dest, relative(src, o.path)) : null;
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
