// Edits. Each returns a new project; the input is never changed. Written: note and drum steps,
// pattern first/last step, sync rate, direction, scenes and chains (registry `verified`), and
// automation lanes, whose storage is known (32 steps × 6 points, 0–127, 0xFF = none) though which
// parameter each lane drives is `partial`. Everything else is carried over byte for byte, except
// what CIRCUIT-HACKS ties to the edited data (modlanes.ts): section sums and per-pattern lanes.
import * as L from "./layout.ts";
import { buildDrumPattern, buildNotePattern, parseDrumPattern, parseNotePattern, type DrumPattern, type NotePattern } from "./pattern.ts";
import { readDrumPattern, readNotePattern, type Chain, type Project } from "./project.ts";
import { clearModLanes, copyModLanes, hasModLanes, keepSectionSums } from "./modlanes.ts";
import type { LaneKind } from "./lanes.ts";
import { clearProjectOwnSynthBlocks, ownSynthBlockAt, writeProjectOwnSynthBlocks } from "./ownsynth.ts";
import { DRUM_PATTERN_FIELDS, HACKS_EDIT_FIELDS, NOTE_PATTERN_FIELDS, OWN_SYNTH_BLOCK_FIELD, SESSION_FIELDS, type Field } from "./registry.ts";
import { NAME_LEN, PATCH_PARAMS } from "@circuit-desk/patch";

function int(what: string, v: number, min: number, max: number): void {
  if (!Number.isInteger(v) || v < min || v > max) throw new RangeError(`${what} must be a whole number ${min}–${max}, got ${v}`);
}

const sameUnit = (a: NotePattern["steps"][number]["units"][number], b: typeof a | undefined): boolean =>
  !!b && a.on === b.on && a.note === b.note && a.gate === b.gate && a.tie === b.tie && a.micro === b.micro && a.velocity === b.velocity;

/**
 * Throws on any value the device cannot store. With `base`, values equal to the base's are not
 * checked: what the device saved is kept as it is (one factory project stores a note 128).
 */
export function checkNotePattern(m: NotePattern, base?: NotePattern): void {
  if (m.steps.length !== L.NSTEPS) throw new RangeError(`a pattern has ${L.NSTEPS} steps, got ${m.steps.length}`);
  m.steps.forEach((st, s) => {
    const old = base?.steps[s];
    if (st.probability !== old?.probability) int(`step ${s + 1} probability`, st.probability, 0, 7);
    if (st.units.length !== L.UNITS) throw new RangeError(`step ${s + 1} has ${L.UNITS} note slots, got ${st.units.length}`);
    st.units.forEach((u, k) => {
      if (!u.on || sameUnit(u, old?.units[k])) return;
      const at = `step ${s + 1} note ${k + 1}`;
      int(`${at} note`, u.note, 0, 127);
      int(`${at} velocity`, u.velocity, 1, 127);
      int(`${at} gate`, u.gate, 1, 96);
      int(`${at} micro-step`, u.micro, 0, 5);
    });
  });
  checkSettings(m.settings, base?.settings);
}

export function checkDrumPattern(m: DrumPattern, base?: DrumPattern): void {
  if (m.steps.length !== L.NSTEPS) throw new RangeError(`a pattern has ${L.NSTEPS} steps, got ${m.steps.length}`);
  m.steps.forEach((st, s) => {
    const old = base?.steps[s];
    if (old && old.velocity === st.velocity && old.probability === st.probability && old.microSteps === st.microSteps) return;
    int(`step ${s + 1} velocity`, st.velocity, 0, 127);
    int(`step ${s + 1} probability`, st.probability & 7, 0, 7);
    int(`step ${s + 1} micro-steps`, st.microSteps, 0, 63);
  });
  checkSettings(m.settings, base?.settings);
}

function checkSettings(s: NotePattern["settings"], base?: NotePattern["settings"]): void {
  if (base && s.lastStep === base.lastStep && s.firstStep === base.firstStep && s.syncRate === base.syncRate && s.direction === base.direction) return;
  int("last step", s.lastStep, 0, 31);
  int("first step", s.firstStep, 0, 31);
  int("sync rate", s.syncRate, 0, 7);
  int("direction", s.direction, 0, 3);
}

function checkChain(what: string, c: Chain, max: number): void {
  int(`${what} first`, c.first, 0, max);
  int(`${what} last`, c.last, 0, max);
  if (c.first > c.last) throw new RangeError(`${what}: first (${c.first + 1}) is after last (${c.last + 1})`);
}

export function writeNotePattern(p: Project, track: number, index: number, m: NotePattern): Project {
  int("track", track, 0, 3); int("pattern", index, 0, L.PATTERNS_PER_TRACK - 1);
  const o = L.notePatternOffset(track, index);
  checkNotePattern(m, parseNotePattern(p.bytes.slice(o, o + L.PAT)));
  const out = p.bytes.slice();
  out.set(buildNotePattern(m, out.slice(o, o + L.PAT)), o);
  keepSectionSums(p, out);
  return { bytes: out };
}

export function writeDrumPattern(p: Project, drum: number, index: number, m: DrumPattern): Project {
  int("drum", drum, 0, 3); int("pattern", index, 0, L.PATTERNS_PER_TRACK - 1);
  const o = L.drumPatternOffset(drum, index);
  checkDrumPattern(m, parseDrumPattern(p.bytes.slice(o, o + L.DPAT)));
  const out = p.bytes.slice();
  out.set(buildDrumPattern(m, out.slice(o, o + L.DPAT)), o);
  return { bytes: out };
}

/**
 * Replaces automation lane `lane` (0-based) of pattern `index` of `track` (0–7: Synth 1, Synth 2,
 * MIDI 1, MIDI 2, Drum 1–4) with `points`: 192 values (32 steps × 6 points), each 0–127 or null.
 */
export function writeLane(p: Project, track: number, index: number, lane: number, points: readonly (number | null)[]): Project {
  int("track", track, 0, 7); int("pattern", index, 0, L.PATTERNS_PER_TRACK - 1);
  int("lane", lane, 0, track < 4 ? L.NLANES - 1 : L.DLANES - 1);
  if (points.length !== L.LANE) throw new RangeError(`a lane has ${L.LANE} points (32 steps × 6), got ${points.length}`);
  points.forEach((v, k) => { if (v !== null) int(`point ${k + 1}`, v, 0, 127); });
  const o = track < 4 ? L.notePatternOffset(track, index) + L.LANE0 : L.drumPatternOffset(track - 4, index) + L.DLANE0;
  const out = p.bytes.slice();
  out.set(points.map((v) => (v === null ? 0xff : v)), o + L.LANE * lane);
  keepSectionSums(p, out);
  return { bytes: out };
}

/** The kind of track 0–7 (Synth 1, Synth 2, MIDI 1, MIDI 2, Drum 1–4): lanes mean the same thing only within a kind. */
export function trackKind(track: number): LaneKind {
  int("track", track, 0, 7);
  return track < 2 ? "synth" : track < 4 ? "midi" : "drum";
}

/** Where pattern `index` of track 0–7 starts, its size, and where its settings and lanes sit inside it. */
function patternBlock(track: number, index: number): { at: number; size: number; sett: number; lane0: number } {
  int("track", track, 0, 7); int("pattern", index, 0, L.PATTERNS_PER_TRACK - 1);
  return track < 4
    ? { at: L.notePatternOffset(track, index), size: L.PAT, sett: L.SETT, lane0: L.LANE0 }
    : { at: L.drumPatternOffset(track - 4, index), size: L.DPAT, sett: L.DSETT, lane0: L.DLANE0 };
}

/** True when pattern `index` of track 0–7 has no notes or hits and no automation point, CIRCUIT-HACKS lanes included. */
export function patternIsEmpty(p: Project, track: number, index: number): boolean {
  const b = patternBlock(track, index);
  const lanes = p.bytes.subarray(b.at + b.lane0, b.at + b.size);
  if (lanes.some((v) => v !== 0xff) || hasModLanes(p, track, index)) return false;
  return track < 4
    ? readNotePattern(p, track, index).steps.every((s) => s.units.every((u) => !u.on))
    : readDrumPattern(p, track - 4, index).steps.every((s) => s.velocity === 0);
}

/**
 * Clears pattern `index` of track 0–7 as a new project has it: every step empty at probability 7 (always),
 * every automation lane without points, CIRCUIT-HACKS' extra and Macros 2 lanes included. The pattern's
 * settings (first/last step, rate, direction, and the bytes CIRCUIT-HACKS keeps beside them) are kept.
 */
export function clearPattern(p: Project, track: number, index: number): Project {
  patternBlock(track, index);
  const done = (q: Project): Project => {
    const out = q.bytes.slice();
    clearModLanes(p, out, track, index);
    return { bytes: out };
  };
  if (track < 4) {
    const m = readNotePattern(p, track, index);
    for (const st of m.steps) { st.probability = 7; st.byte2 = 0; st.byte3 = 0; st.units = st.units.map((u) => ({ ...u, on: false })); }
    m.lanes = m.lanes.map(() => new Uint8Array(L.LANE).fill(0xff));
    return done(writeNotePattern(p, track, index, m));
  }
  const m = readDrumPattern(p, track - 4, index);
  for (const st of m.steps) { st.velocity = 0; st.probability = 7; st.sampleFlip = 0xff; st.microSteps = 0; }
  m.lanes = m.lanes.map(() => new Uint8Array(L.LANE).fill(0xff));
  return writeDrumPattern(p, track - 4, index, m);
}

/**
 * Copies pattern `fromIndex` of track `fromTrack` over pattern `toIndex` of `toTrack` (tracks 0–7, of
 * the same kind: Synth to Synth, MIDI to MIDI, Drum to Drum). Copied byte for byte: the steps, the
 * settings the device reads (last/first step, sync rate, direction) and every automation lane,
 * CIRCUIT-HACKS' extra and Macros 2 lanes included. The destination's settings bytes 4–39 are kept:
 * CIRCUIT-HACKS stores project-wide data there by pattern number (registry).
 */
export function copyPattern(p: Project, fromTrack: number, fromIndex: number, toTrack: number, toIndex: number): Project {
  const from = patternBlock(fromTrack, fromIndex), to = patternBlock(toTrack, toIndex);
  if (fromTrack === toTrack && fromIndex === toIndex) throw new RangeError("a pattern cannot be copied onto itself");
  const a = trackKind(fromTrack), b = trackKind(toTrack);
  if (a !== b) throw new RangeError(`a ${a} pattern can only be copied to a ${a} track, not a ${b} track: its automation lanes drive different things`);
  const out = p.bytes.slice();
  out.set(p.bytes.subarray(from.at, from.at + from.sett + 4), to.at);
  out.set(p.bytes.subarray(from.at + from.lane0, from.at + from.size), to.at + to.lane0);
  copyModLanes(p, out, fromTrack, fromIndex, toTrack, toIndex);
  keepSectionSums(p, out);
  return { bytes: out };
}

/** `entry` 0 is the scene chain (scenes 0–15); 1–8 are the pattern chains of the 8 tracks (0–7). */
export function writeChain(p: Project, entry: number, c: Chain): Project {
  int("chain entry", entry, 0, L.NCHAINS - 1);
  checkChain(entry === 0 ? "scene chain" : `track ${entry} chain`, c, entry === 0 ? L.NSCENES - 1 : L.PATTERNS_PER_TRACK - 1);
  const out = p.bytes.slice();
  out[L.CHAIN0 + 4 * entry] = c.first; out[L.CHAIN0 + 4 * entry + 1] = c.last;
  return { bytes: out };
}

/** Stores the 8 track chains of a scene and marks it saved. */
export function writeScene(p: Project, scene: number, chains: readonly Chain[]): Project {
  int("scene", scene, 0, L.NSCENES - 1);
  if (chains.length !== L.NTRACKS) throw new RangeError(`a scene has ${L.NTRACKS} track chains, got ${chains.length}`);
  chains.forEach((c, t) => checkChain(`scene ${scene + 1} track ${t + 1}`, c, L.PATTERNS_PER_TRACK - 1));
  const out = p.bytes.slice(), o = L.SCENE0 + scene * L.SCENE_SIZE;
  chains.forEach((c, t) => { out[o + 4 * t] = c.first; out[o + 4 * t + 1] = c.last; });
  out[o + L.SCENE_SAVED] = 1;
  keepSectionSums(p, out);
  return { bytes: out };
}

/**
 * Replaces Synth 1 (0) or Synth 2 (1)'s 340-byte patch. The bytes are a whole patch, built with
 * packages/patch `buildPatch` so only the edited parameters differ. Status `partial` (registry).
 */
export function writePatch(p: Project, synth: number, patch: Uint8Array): Project {
  int("synth", synth, 0, 1);
  if (patch.length !== L.PATCH_SIZE) throw new RangeError(`a synth patch is ${L.PATCH_SIZE} bytes, got ${patch.length}`);
  const out = p.bytes.slice();
  out.set(patch, L.PATCH0 + synth * L.PATCH_SIZE);
  return { bytes: out };
}

/**
 * Writes a patch as MIDI 1 (0) or MIDI 2 (1)'s CIRCUIT-HACKS own synth (see writeProjectOwnSynthBlocks).
 * Status `partial` (registry): the layout is read from the firmware's builder, not checked on a device.
 */
export function writeOwnSynth(p: Project, track: 0 | 1, pad: Uint8Array, fm8: Uint8Array | null): Project {
  const out = p.bytes.slice();
  writeProjectOwnSynthBlocks(out, track, pad, fm8);
  keepSectionSums(p, out);
  return { bytes: out };
}

/** Removes MIDI 1 (0) or MIDI 2 (1)'s own synth from the project (see clearProjectOwnSynthBlocks). */
export function removeOwnSynth(p: Project, track: 0 | 1): Project {
  const out = p.bytes.slice();
  clearProjectOwnSynthBlocks(out, track);
  keepSectionSums(p, out);
  return { bytes: out };
}

/** The patch parameter at a byte inside a synth patch: "name" for bytes 0–15. */
function patchFieldAt(rel: number): string {
  if (rel < NAME_LEN) return "name";
  return PATCH_PARAMS.find((x) => x.address === rel)?.id ?? `byte ${rel}`;
}

export interface ChangedRange {
  offset: number;
  length: number;
  /** The registry field, with the pattern for pattern fields (e.g. "MIDI 1 pattern 3: steps"). */
  field: string;
  status: Field["status"] | "after-stock";
}

function fieldAt(offset: number): { field: string; status: ChangedRange["status"] } {
  if (offset >= L.SESS_SIZE) return { field: "data after the stock part", status: "after-stock" };
  const own = ownSynthBlockAt(offset);
  if (own) return { field: own, status: OWN_SYNTH_BLOCK_FIELD.status };
  const inPattern = (base: number, size: number, count: number, names: readonly string[], fields: readonly Field[]): { field: string; status: Field["status"] } | null => {
    if (offset < base || offset >= base + size * count) return null;
    const n = Math.floor((offset - base) / size), rel = (offset - base) % size;
    const f = fields.find((x) => rel >= x.offset && rel < x.offset + x.size);
    return { field: `${names[Math.floor(n / 8)]} pattern ${(n % 8) + 1}: ${f?.id ?? "?"}`, status: f?.status ?? "unknown" };
  };
  const hit = inPattern(L.SYNTH0, L.PAT, 16, ["Synth 1", "Synth 2"], NOTE_PATTERN_FIELDS)
    ?? inPattern(L.MIDI0, L.PAT, 16, ["MIDI 1", "MIDI 2"], NOTE_PATTERN_FIELDS)
    ?? inPattern(L.DRUM0, L.DPAT, 32, L.DRUM_TRACKS, DRUM_PATTERN_FIELDS);
  if (hit) return hit;
  // Synth patches: name the parameter, e.g. "Synth 1 patch: filter.frequency".
  if (offset >= L.PATCH0 && offset < L.PATCH0 + 2 * L.PATCH_SIZE) {
    const s = Math.floor((offset - L.PATCH0) / L.PATCH_SIZE);
    const entry = SESSION_FIELDS.find((x) => x.id === `patch.synth${s + 1}`);
    return { field: `Synth ${s + 1} patch: ${patchFieldAt((offset - L.PATCH0) % L.PATCH_SIZE)}`, status: entry?.status ?? "unknown" };
  }
  const f = SESSION_FIELDS.find((x) => offset >= x.offset && offset < x.offset + x.size);
  return { field: f?.id ?? "?", status: f?.status ?? "unknown" };
}

/** The CIRCUIT-HACKS sequencer data a changed byte belongs to, or null. */
function hacksFieldAt(offset: number, now: number): { field: string; status: ChangedRange["status"] } | null {
  const hit = (key: keyof typeof HACKS_EDIT_FIELDS, where = ""): { field: string; status: ChangedRange["status"] } => ({ field: `${where}${HACKS_EDIT_FIELDS[key].id}`, status: HACKS_EDIT_FIELDS[key].status });
  if (offset >= L.TAIL + 998 && offset < L.TAIL + 1000) return hit("drumStepMark");
  if (offset >= L.TAIL && offset < L.TAIL + 48) return hit("chainBlock");
  if (offset >= L.TAIL + 280 && offset < L.TAIL + 317) return hit("arpeggiator");
  if (offset >= L.TAIL + 320 && offset < L.TAIL + 357) return hit("arpModifiers");
  for (const [base, names] of [[L.SYNTH0, ["Synth 1", "Synth 2"]], [L.MIDI0, ["MIDI 1", "MIDI 2"]]] as const) {
    if (offset < base || offset >= base + 16 * L.PAT) continue;
    const n = Math.floor((offset - base) / L.PAT), rel = (offset - base) % L.PAT, byte = rel % L.STEP;
    if (rel === L.SETT + 7) return hit("playOrder", `${names[Math.floor(n / 8)]} pattern ${(n % 8) + 1}: `);
    if (rel >= L.SETT + 4 && rel < L.SETT + 7) return hit("chainRule", `${names[Math.floor(n / 8)]} pattern ${(n % 8) + 1}: `);
    // Zero is what the stock writes in a step's bytes 2 and 3 (clearing a pattern).
    return rel < L.SETT && (byte === 2 || byte === 3) && now !== 0 ? hit("stepMods", `${names[Math.floor(n / 8)]} pattern ${(n % 8) + 1}: `) : null;
  }
  if (offset >= L.DRUM0 && offset < L.DRUM0 + 32 * L.DPAT) {
    const n = Math.floor((offset - L.DRUM0) / L.DPAT), rel = (offset - L.DRUM0) % L.DPAT;
    const where = `${L.DRUM_TRACKS[Math.floor(n / 8)]} pattern ${(n % 8) + 1}: `;
    if (rel === L.DSETT + 7) return hit("playOrder", where);
    if (rel >= L.DSETT + 4 && rel < L.DSETT + 7) return hit("chainRule", where);
    return rel >= 0x88 && rel < 0x88 + L.NSTEPS ? hit("drumStepMods", where) : null;
  }
  return null;
}

/** The byte ranges where `b` differs from `a`, each labelled with its field. */
export function changedRanges(a: Uint8Array, b: Uint8Array): ChangedRange[] {
  const out: ChangedRange[] = [];
  const n = Math.max(a.length, b.length);
  let i = 0;
  while (i < n) {
    if (a[i] === b[i]) { i++; continue; }
    const at = (k: number) => hacksFieldAt(k, b[k] ?? 0) ?? fieldAt(k);
    const start = i, { field, status } = at(i);
    while (i < n && a[i] !== b[i] && at(i).field === field) i++;
    out.push({ offset: start, length: i - start, field, status });
  }
  return out;
}
