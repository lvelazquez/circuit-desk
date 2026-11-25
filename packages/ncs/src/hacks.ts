// What the CIRCUIT-HACKS firmware's sequencer features store in a project file. Read-only: the
// writers are in hacksedit.ts. A stock firmware ignores all of it.
//
// The layouts are those of the newest builds (circuit-hacks-rc, MIT, (c) 2026 Ghillermo; paths
// below are in that repository), except where a reader says "RC4": the published release
// candidates (RC4 – RC4.16) never got the redesigned random-mutate and dynamics (Beta 5.3+,
// Alpha 7), so those two read differently there. Other older meanings are not decoded. Data in a project's tail can be garbage (factory packs), so every block there needs
// its mark and, where the firmware has one, its checksum.
//
// - Note step byte 2: random-mutate level (tools/mutate39.py:58-66, use_mut2 / use_mut3).
// - Note step byte 3: frequency - 1 in bits 0-2 (tools/stepmod.py:15), dynamics in bits 4-5 and
//   the micro-step toggle in bit 6 (tools/mutate39.py:60-61, use_mut2).
// - Drum step byte at pattern + 0x88 + step, only in a project marked "DQ" at tail + 998
//   (tools/drumpat.py:14-16, :44-46): dynamics bits 0-1, frequency - 1 bits 3-5, mutate level
//   bits 6-7 and bit 2 (drumpat.py c_dqplay, "pl_mu").
// - Tail + 536 + track: 0xA0 | drum micro steps << 4 | the mutate factor (tools/mutate39.py:77-78,
//   c_mgget / c_mgfac).
// - Pattern settings byte 7: play order (tools/playmode.py:13-14, c_pminfo).
// - Arpeggiator: "ARP1" block at tail + 280, modifiers "ARM1" at tail + 320 (tools/arp.py:164-170,
//   c_arblk / c_arsum; use_mods).
// - Pattern-group chains: "CTC1" at the start of the tail (tools/patchain.py:12-14, :67, c_pcvalid)
//   and the "SCN3" section after the extra lanes (tools/scrules.py:19-23, :40-52, sr_load).
// - Per-pattern chain rules of the RC builds, which never got the groups: settings bytes 4-6 = times,
//   B + 1, C + 1 (tools/patchain.py c_pcrule, c_pcget), in a "CTC1" project.
// - Extra automation lanes of the own synth: "XLN1" after the stock file (tools/xlanes.py:1-9, :56-64,
//   :260-265 c_xlsum, :438-476 c_xlload).
// - Step-drummer of MIDI 1 / 2: byte 5 of the own-synth record (tools/mpatch.py:16-19) and the "PV"
//   block at tail + 988 (tools/sdpv.py:13-16, c_pvok / c_pvset).
// - Pattern mutate lists: tail + 367 and each scene's bytes 34-39 (tools/patmut.py:12-14, c_pmblk,
//   c_pmscr, c_pmgen / model).
// - Jump sequencer ("step flip"): tail + 364 (tools/jumpseq.py:20-21, c_jsad with use_sig2).
import * as P from "@circuit-desk/patch";
import * as L from "./layout.ts";
import { readProjectOwnSynth } from "./ownsynth.ts";
import type { Project } from "./project.ts";

/** Tracks are 0–7: Synth 1, Synth 2, MIDI 1, MIDI 2, Drum 1–4. */
const TAIL_FACTOR = 536;
const TAIL_ARP = 280;
const TAIL_ARP_MODS = 320;
const TAIL_DRUM_MARK = 998;
const DRUM_STEP_BYTES = 0x88;
const SCN3_HEADER = 16;
const SCN3_DATA = 564;
const TAIL_JUMP = 364;
const TAIL_MUTLIST = 367;
const TAIL_STEPDRUM = 988;
const SCENE_MUTLIST = 34;
const XLN1_SLOTS = 25;
const XLN1_BLOCK = L.XLN1_DATA / 16;
/** Bytes of MIDI 1 / 2's 16 patterns, which the extra lanes are tied to by their sum. */
const MIDI_PATTERNS = 2 * L.PATTERNS_PER_TRACK * L.PAT;

function u8(b: Uint8Array, i: number): number {
  return b[i] ?? 0;
}
function u16(b: Uint8Array, i: number): number {
  return u8(b, i) | (u8(b, i + 1) << 8);
}
function u32(b: Uint8Array, i: number): number {
  return (u16(b, i) | (u16(b, i + 2) << 16)) >>> 0;
}
function hasMark(b: Uint8Array, at: number, mark: string): boolean {
  for (let i = 0; i < mark.length; i++) if (b[at + i] !== mark.charCodeAt(i)) return false;
  return true;
}
function patternAt(track: number, pattern: number): number {
  return track < 4 ? L.notePatternOffset(track, pattern) : L.drumPatternOffset(track - 4, pattern);
}

export interface StepMod {
  /** 0 = off. 1–3: another note of the scale (a drum: the sample beside it); 4–7: an octave (a drum: another row of samples). */
  mutate: number;
  /** The step plays on the last of every `frequency` plays of its pattern (1 = every play). */
  frequency: number;
  /** 0 = none. Notes: 1 ghost, 2 accent, 3 length. Drums: 1 or 3 low with a roller, 2 high. */
  dynamics: number;
  /** Notes: the step's units may start up to two micro steps earlier or later. */
  microMoves: boolean;
}

/** The mods in a note step's bytes 2 and 3. */
export function noteStepMod(byte2: number, byte3: number): StepMod {
  return { mutate: byte2 & 7, frequency: (byte3 & 7) + 1, dynamics: (byte3 >> 4) & 3, microMoves: (byte3 & 0x40) !== 0 };
}

/** A step's mods as the RC4 builds read them (tools/stepmod.py with use_dyn2, mutate39.py and drumpat.py without use_mut2). */
export interface RcStepMod {
  /** The step plays on the last of every `frequency` plays (1 = every play). */
  frequency: number;
  /** 0 = off. Note tracks 1–7 (octave and scale-note chances); drums 1–3 (another sample). */
  mutate: number;
  /** 0 = off, 1–7: a row of the timing and velocity table (stepmod.py:94, DYN2). */
  dynamics: number;
}

/** Note step bytes 2 and 3 in the RC4 layout (mutate39.py c_mutnote; stepmod.py c_rfmask: dynamics in bits 4-6). */
export function rcNoteStepMod(byte2: number, byte3: number): RcStepMod {
  return { frequency: (byte3 & 7) + 1, mutate: byte2 & 7, dynamics: (byte3 >> 4) & 7 };
}

/** A drum step byte in the RC4 layout (drumpat.py:30-31, c_dqplay): dynamics bits 0-2, frequency - 1 bits 3-5, mutate bits 6-7. */
export function rcDrumStepMod(v: number): RcStepMod {
  return { frequency: ((v >> 3) & 7) + 1, mutate: v >> 6, dynamics: v & 7 };
}

/** The 32 raw step bytes of a drum pattern, or null when the project is not marked as having step mods. */
export function readDrumStepBytes(p: Project, drum: number, pattern: number): Uint8Array | null {
  if (!hasMark(p.bytes, L.TAIL + TAIL_DRUM_MARK, "DQ")) return null;
  const at = L.drumPatternOffset(drum, pattern) + DRUM_STEP_BYTES;
  return p.bytes.slice(at, at + L.NSTEPS);
}

/** The mods of a drum pattern's 32 steps, or null when the project is not marked as having any. */
export function readDrumStepMods(p: Project, drum: number, pattern: number): StepMod[] | null {
  if (!hasMark(p.bytes, L.TAIL + TAIL_DRUM_MARK, "DQ")) return null;
  const at = L.drumPatternOffset(drum, pattern) + DRUM_STEP_BYTES;
  return Array.from({ length: L.NSTEPS }, (_, s) => {
    const v = u8(p.bytes, at + s);
    return { mutate: (v >> 6) | (v & 4), frequency: ((v >> 3) & 7) + 1, dynamics: v & 3, microMoves: false };
  });
}

export interface MutateSettings {
  /** Multiplies every mutate and dynamics chance: 0, 1, 2, 4 or 8. */
  factor: number;
  /** Drum tracks: the hits of a step may move one or two micro steps. */
  drumMicroMoves: boolean;
}

export function readMutateSettings(p: Project, track: number): MutateSettings {
  const v = u8(p.bytes, L.TAIL + TAIL_FACTOR + track);
  if ((v & 0xe0) !== 0xa0 || (v & 15) > 8) return { factor: 1, drumMicroMoves: false };
  const f = v & 15;
  return { factor: f < 2 ? f : f >= 8 ? 8 : f >= 4 ? 4 : 2, drumMicroMoves: track >= 4 && (v & 0x10) !== 0 };
}

export type PlayOrder = "fractal" | "deconstructed";

/** A pattern's own play order, or null for the stock's direction. */
export function readPlayOrder(p: Project, track: number, pattern: number): PlayOrder | null {
  const s = patternAt(track, pattern) + (track < 4 ? L.SETT : L.DSETT);
  const last = u8(p.bytes, s), first = u8(p.bytes, s + 1), order = u8(p.bytes, s + 7);
  if (first > last || last > 31) return null;
  return order === 1 ? "fractal" : order === 2 ? "deconstructed" : null;
}

/** The diagonals of each 4 × 4 half of the 32 steps (tools/playmode.py:50-51). */
const DECONSTRUCTED: readonly number[] = [0, 16].flatMap((half) =>
  [0, 1, 2, 3].flatMap((d) => [0, 1, 2, 3].map((r) => half + r * 4 + ((r + d) % 4))));

/** The steps (0-based in the pattern's 32) one play of the order goes through, from `first` to `last`. */
export function playOrderSteps(order: PlayOrder, first: number, last: number): number[] {
  if (order === "deconstructed") return DECONSTRUCTED.filter((s) => s >= first && s <= last);
  const out: number[] = [];
  for (let end = first; end <= last; end++) for (let s = first; s <= end; s++) out.push(s);
  return out;
}

/** A block of 4 mark bytes, a checksum and 32 bytes (tools/arp.py c_arblk / c_arsum). */
function tailBlock(p: Project, offset: number, mark: string): Uint8Array | null {
  const at = L.TAIL + offset;
  if (!hasMark(p.bytes, at, mark)) return null;
  const data = p.bytes.subarray(at + 5, at + 37);
  if (data.length !== 32) return null;
  const sum = data.reduce((s, v) => s + v, 0x5a) & 0xff;
  return sum === u8(p.bytes, at + 4) ? data : null;
}

export type ArpOrder = "up" | "down" | "pingpong" | "random" | "fractal" | "deconstructed";
export const ARP_ORDERS: readonly ArpOrder[] = ["up", "down", "pingpong", "random", "fractal", "deconstructed"];

export interface Arpeggiator {
  order: ArpOrder;
  /** Index into SYNC_RATE_TICKS, or null to follow the pattern's sync rate. */
  rate: number | null;
  /** Octave spread: 0 none, 1 one up, 2 one up and one down, 3 two up and one down. */
  spread: number;
  /** When the octave moves: 0 after each iteration, 1 every note, 2 every 3, 3 every 4. */
  octaveEvery: number;
  /** 0 none, 1 note and dotted note, 2 swing 2:1, 3 every note twice. */
  groove: number;
  /** 0 no reset; 1–3: after the first iteration, back to the start after 1, 3 or 5 notes. */
  reset: number;
}

/** What the project stores for a note pattern's arpeggiator, on or off (zeroes without a good block). */
export function readArpSettings(p: Project, track: number, pattern: number): Arpeggiator & { on: boolean } {
  const v = tailBlock(p, TAIL_ARP, "ARP1")?.[track * 8 + pattern] ?? 0;
  const m = tailBlock(p, TAIL_ARP_MODS, "ARM1")?.[track * 8 + pattern] ?? 0;
  const rate = (v >> 3) & 15;
  return { on: (v & 0x80) !== 0, order: ARP_ORDERS[v & 7] ?? "up", rate: rate >= 1 && rate <= 8 ? rate - 1 : null, spread: m & 3, octaveEvery: (m >> 2) & 3, groove: (m >> 4) & 3, reset: m >> 6 };
}

/** The arpeggiator of a note track's (0–3) pattern, or null when it is off. */
export function readArpeggiator(p: Project, track: number, pattern: number): Arpeggiator | null {
  if (track < 0 || track > 3 || pattern < 0 || pattern > 7) return null;
  const v = tailBlock(p, TAIL_ARP, "ARP1")?.[track * 8 + pattern] ?? 0;
  const order = ARP_ORDERS[v & 7];
  if (!(v & 0x80) || !order) return null;
  const rate = (v >> 3) & 15;
  const m = tailBlock(p, TAIL_ARP_MODS, "ARM1")?.[track * 8 + pattern] ?? 0;
  return { order, rate: rate >= 1 && rate <= 8 ? rate - 1 : null, spread: m & 3, octaveEvery: (m >> 2) & 3, groove: (m >> 4) & 3, reset: m >> 6 };
}

/** A run of consecutive patterns (0–7) played `repeats` times. */
export interface PatternGroup {
  start: number;
  end: number;
  repeats: number;
}

/** A track's chain: up to three groups, in the order they play, then again from the first. Null = the stock's chain. */
export type GroupChain = PatternGroup[] | null;

export interface HacksScene {
  /** The chain mode this scene was saved in. */
  chainMode: boolean;
  /** How many times the scene plays before the next one, 1–8. */
  repeats: number;
  /** Each track's chain saved with the scene, or null when the scene saved none (the chains stay as they were). */
  chains: GroupChain[] | null;
}

export interface HacksChains {
  /** The chain mode the project was saved in. */
  chainMode: boolean;
  /** Each of the 8 tracks' current chain. */
  current: GroupChain[];
  scenes: HacksScene[];
}

/** One chain word: three 10-bit groups (start, length - 1, repeats - 1); bits 30 / 31 = the second / third is there. */
function groupChain(word: number): GroupChain {
  const out: PatternGroup[] = [];
  for (let g = 0; g < 3; g++) {
    if (g && !((word >>> (29 + g)) & 1)) continue;
    const f = (word >>> (10 * g)) & 0x3ff;
    const start = f & 7, end = start + ((f >> 3) & 7);
    if (end > 7) return null;
    out.push({ start, end, repeats: ((f >> 6) & 15) + 1 });
  }
  return out;
}

function ctcValid(b: Uint8Array): boolean {
  const t = L.TAIL;
  return hasMark(b, t, "CTC1") && ((b.subarray(t + 5, t + 48).reduce((s, v) => s + v, 0) ^ 0x5a) & 0xff) === u8(b, t + 4);
}

/** The SCN3 section's data when the section is whole and belongs to the project's scenes. */
function scn3(b: Uint8Array): { bitmap: number; data: number } | null {
  const at = L.SCN3_AT;
  if (b.length < at + SCN3_HEADER + SCN3_DATA || !hasMark(b, at, "SCN3")) return null;
  if (u16(b, at + 4) !== 3 || u32(b, at + 8) !== SCN3_DATA) return null;
  let sum = 0;
  for (let i = L.SCENE0; i < L.SCENE0 + L.NSCENES * L.SCENE_SIZE; i += 4) sum = (sum + u32(b, i)) >>> 0;
  return sum === u32(b, at + 12) ? { bitmap: u16(b, at + 6), data: at + SCN3_HEADER } : null;
}

/** Pattern-group chains and scene repeats, or null when the project has neither. */
export function readHacksChains(p: Project): HacksChains | null {
  const b = p.bytes, t = L.TAIL;
  const ctc = ctcValid(b);
  const s = scn3(b);
  if (!ctc && !s) return null;
  const chainsAt = (mask: number, words: number): GroupChain[] =>
    Array.from({ length: L.NTRACKS }, (_, k) => ((mask >> k) & 1 ? groupChain(u32(b, words + 4 * k)) : null));
  return {
    chainMode: ctc && u8(b, t + 5) !== 0,
    current: s ? chainsAt(u8(b, s.data), s.data + 4) : Array.from({ length: L.NTRACKS }, () => null),
    scenes: Array.from({ length: L.NSCENES }, (_, e) => {
      const reps = ctc ? u8(b, t + 24 + e) : 1;
      return {
        chainMode: ctc && u8(b, t + 8 + e) !== 0,
        repeats: reps >= 1 && reps <= 8 ? reps : 1,
        chains: s && (s.bitmap >> e) & 1 ? chainsAt(u8(b, s.data + 36 + e), s.data + 52 + 32 * e) : null,
      };
    }),
  };
}

/** One destination of the own synth in a pattern of MIDI 1 / 2: two values a step (its start and its middle). */
export interface ExtraLane {
  /** The own-synth code, 1–34. */
  code: number;
  /** 32 steps × 2 lane values 0–127; 0xFF = none. */
  values: Uint8Array;
}

/**
 * The extra automation lanes by MIDI track (0 = MIDI 1) and pattern, or null when the file has none
 * that the firmware would load: the section must be whole and belong to these MIDI patterns.
 */
export function readExtraLanes(p: Project): ExtraLane[][][] | null {
  const b = p.bytes, at = L.SESS_SIZE;
  if (b.length < at + L.XLN1_HEADER + L.XLN1_DATA || !hasMark(b, at, "XLN1")) return null;
  if (u16(b, at + 4) !== 1 || u32(b, at + 12) !== L.XLN1_DATA) return null;
  let sum = 0;
  for (let i = L.MIDI0; i < L.MIDI0 + MIDI_PATTERNS; i += 4) sum = (sum + u32(b, i)) >>> 0;
  if (sum !== u32(b, at + L.XLN1_SUM_AT)) return null;
  const bitmap = u16(b, at + 6);
  if (!bitmap) return null;
  return [0, 1].map((m) => Array.from({ length: L.PATTERNS_PER_TRACK }, (_, i) => {
    const block = m * L.PATTERNS_PER_TRACK + i, lanes: ExtraLane[] = [];
    if (!((bitmap >> block) & 1)) return lanes;
    const from = at + L.XLN1_HEADER + block * XLN1_BLOCK;
    for (let slot = 0; slot < XLN1_SLOTS; slot++) {
      const code = u8(b, from + slot);
      if (code < 1 || code > P.OWN_CODES) continue;
      const values = from + XLN1_SLOTS + slot * 2 * L.NSTEPS;
      lanes.push({ code, values: b.slice(values, values + 2 * L.NSTEPS) });
    }
    return lanes;
  }));
}

export interface StepDrummer {
  /** Pitch row (knob lane 1): 0 both oscillators' pitch, 1 oscillator 2's, 2–7 wave, FM, mix, env → filter, shape, decay. */
  destination: number;
  /** The second row (knob lane 2): a destination as above, or null. */
  page2: number | null;
  /** The pitch row also moves the notes, in degrees of the scale. */
  pitchVelocity: boolean;
  /** The engine is the FX sequencer: the lanes are taken, but they move no synth value and no note. */
  fxSequencer: boolean;
}

/** The "PV" block's byte for a step-drummer track (0 = MIDI 1, 1 = MIDI 2), 0 without a good block. */
function stepDrumByte(b: Uint8Array, track: number): number {
  const at = L.TAIL + TAIL_STEPDRUM;
  if (!hasMark(b, at, "PV")) return 0;
  const sum = u8(b, at + 2) ^ u8(b, at + 3) ^ u8(b, at + 4) ^ u8(b, at + 5) ^ 0x5a;
  return sum === u8(b, at + 6) ? u8(b, at + 2 + track) : 0;
}

/** MIDI 1 (0) or MIDI 2 (1)'s step-drummer, or null unless the project's own synth is on with it enabled. */
export function readStepDrummer(p: Project, midi: 0 | 1): StepDrummer | null {
  const own = readProjectOwnSynth(p, midi);
  if (!own || !own.sumOk || own.patch.state !== "ok" || !own.patch.flags.on || !own.patch.stepDrummer.enabled) return null;
  const v = stepDrumByte(p.bytes, midi);
  return {
    destination: own.patch.stepDrummer.destination,
    page2: v & 0x08 ? v & 7 : null,
    pitchVelocity: (v & 0x80) !== 0,
    fxSequencer: own.patch.engine === "fx-seq",
  };
}

export interface MutateList {
  /** Bit t: track t plays a list in place of its chain. */
  tracks: number;
  seed: number;
  /** The settings bytes: length, length type and amount; keep slot 1 and no repeats. */
  s0: number;
  s1: number;
}

export interface PatternMutate {
  current: MutateList | null;
  /** Per scene; null = the scene plays no list. */
  scenes: (MutateList | null)[];
}

/** `at`: tracks, seed (2), s0, s1, then the check = (their sum) ^ `xor`. */
function mutateListAt(b: Uint8Array, at: number, xor: number): MutateList | null {
  const sum = (b.subarray(at, at + 5).reduce((s, v) => s + v, 0) ^ xor) & 0xff;
  if (sum !== u8(b, at + 5) || !u8(b, at)) return null;
  return { tracks: u8(b, at), seed: u8(b, at + 1) | (u8(b, at + 2) << 8), s0: u8(b, at + 3), s1: u8(b, at + 4) };
}

/** The pattern mutate lists, or null when the project has none. */
export function readPatternMutate(p: Project): PatternMutate | null {
  const b = p.bytes, t = L.TAIL + TAIL_MUTLIST;
  // The project's block has a mark, the tracks with a list, those not selected, then seed, settings and a check.
  let current: MutateList | null = null;
  if (u8(b, t) === 0xb7 && ((b.subarray(t + 1, t + 7).reduce((s, v) => s + v, 0) ^ 0x5a) & 0xff) === u8(b, t + 7) && u8(b, t + 1)) {
    current = { tracks: u8(b, t + 1), seed: u8(b, t + 3) | (u8(b, t + 4) << 8), s0: u8(b, t + 5), s1: u8(b, t + 6) };
  }
  const scenes = Array.from({ length: L.NSCENES }, (_, e) => {
    const at = L.SCENE0 + e * L.SCENE_SIZE;
    return u8(b, at + L.SCENE_SAVED) ? mutateListAt(b, at + SCENE_MUTLIST, 0xa5) : null;
  });
  return current || scenes.some(Boolean) ? { current, scenes } : null;
}

/**
 * The patterns (0–7) a track plays instead of its chain `first`–`last`: tools/patmut.py c_pmgen, as
 * the newest builds read the settings (eight amounts).
 */
export function mutateListPatterns(track: number, first: number, last: number, m: MutateList): number[] {
  const lo = Math.min(first, last) & 7, hi = Math.max(first, last) & 7, count = hi - lo + 1;
  const stamp = (m.seed | (m.s0 << 16) | (m.s1 << 24)) >>> 0;
  let state = Math.imul((stamp + Math.imul(track, 0x1000193) + Math.imul((lo << 4) | hi, 0x9e37)) >>> 0, 0x9e3779b1) >>> 0;
  const draw = (n: number): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return ((state >>> 16) * n) >>> 16;
  };
  const type = (m.s0 >> 3) & 3, amount = m.s0 >> 5, keep = (m.s1 & 1) !== 0, noRepeat = (m.s1 & 2) !== 0;
  const set = ((m.s0 & 7) ^ 3) + 1;
  const length = type === 1 ? set : type === 2 ? 1 + draw(set) : count;
  const slots: (number | undefined)[] = Array.from({ length }, () => undefined);
  const base = keep && length >= 2 ? 1 : 0;
  if (base) slots[0] = lo;
  if (amount) {
    const covered = Math.min(length, count), eligible = covered - base;
    if (eligible > 0) {
      const changes = Math.max(1, (eligible * (8 - amount) + 4) >> 3);
      const changed = new Set<number>();
      while (changed.size < changes) changed.add(draw(eligible) + base);
      for (let i = base; i < covered; i++) if (!changed.has(i)) slots[i] = lo + i;
    }
  }
  for (let i = 0; i < length; i++) {
    if (slots[i] !== undefined) continue;
    let tries = 16, v: number;
    for (;;) {
      v = lo + draw(count);
      if (!noRepeat || !tries || length <= 1) break;
      tries--;
      if (slots[(i - 1 + length) % length] !== v && slots[(i + 1) % length] !== v) break;
    }
    slots[i] = v;
  }
  return slots as number[];
}

/** Play a pattern `times` times, then jump to `b`; the next time to `c` when there is one. */
export interface ChainRule {
  times: number;
  b: number;
  c: number | null;
}

/**
 * True when settings bytes 4..6 hold Alpha 7's data instead: a Macros 2 lane section, a synth's
 * Macros 2 knob block (0xD9 and a sum in bytes 4 / 5 of its patterns 1–5, tools/novasec.py c_nsxsum)
 * or the global macro view's block (0xD8 in MIDI 2 pattern 8, byte 4, tools/gmview.py use_rows).
 */
function alpha7Settings(b: Uint8Array): boolean {
  if (hasMark(b, L.M2L_AT, "M2L1") || u8(b, L.notePatternOffset(3, 7) + L.SETT + 4) === 0xd8) return true;
  return [0, 1].some((synth) => {
    const at = (k: number): number => u8(b, L.notePatternOffset(synth, k >> 1) + L.SETT + 4 + (k & 1));
    let sum = 0;
    for (let k = 2; k < 10; k++) sum += at(k);
    return at(0) === 0xd9 && at(1) === ((sum ^ 0xa5) & 0xff);
  });
}

/** Why settings bytes 4..6 are not rules in this project (it holds data of the later builds), or null. */
export function chainRulesBlocked(p: Project): string | null {
  const b = p.bytes;
  return hasMark(b, L.SESS_SIZE, "XLN1") || hasMark(b, L.SCN3_AT, "SCN3") || alpha7Settings(b)
    ? "this project holds data of the beta or alpha builds, which keep other things where the release candidates keep their chain rules"
    : null;
}

/** The rule stored for one pattern of track 0–7, whether or not chain mode is on; null when none can run. */
export function readPatternRule(p: Project, track: number, pattern: number): ChainRule | null {
  const at = patternAt(track, pattern) + (track < 4 ? L.SETT : L.DSETT) + 4;
  const times = u8(p.bytes, at), to = u8(p.bytes, at + 1), then = u8(p.bytes, at + 2);
  if (times < 1 || times > 8 || to < 1 || to > 8 || then > 8 || to - 1 === pattern) return null;
  return { times, b: to - 1, c: then ? then - 1 : null };
}

/** The chain mode and each scene's flag and repeats from a good "CTC1" block (the defaults without one). */
export function readChainFlags(p: Project): { chainMode: boolean; scenes: { chainMode: boolean; repeats: number }[] } {
  const b = p.bytes, t = L.TAIL, ctc = ctcValid(b);
  return {
    chainMode: ctc && u8(b, t + 5) !== 0,
    scenes: Array.from({ length: L.NSCENES }, (_, e) => {
      const reps = ctc ? u8(b, t + 24 + e) : 1;
      return { chainMode: ctc && u8(b, t + 8 + e) !== 0, repeats: reps >= 1 && reps <= 8 ? reps : 1 };
    }),
  };
}

/**
 * The RC builds' per-pattern rules by track and pattern. Null unless the project can only be theirs:
 * a good "CTC1" block, no section or settings data of the later builds, and at least one rule that can run.
 */
export function readChainRules(p: Project): (ChainRule | null)[][] | null {
  if (!ctcValid(p.bytes) || chainRulesBlocked(p)) return null;
  const rules = Array.from({ length: L.NTRACKS }, (_, t) => Array.from({ length: L.PATTERNS_PER_TRACK }, (_, i) => readPatternRule(p, t, i)));
  return rules.some((list) => list.some(Boolean)) ? rules : null;
}

/** The track (0–7) MIDI 1 and MIDI 2 point at as jump sequencers (they then play no notes), or null. */
export function readJumpTargets(p: Project): [number | null, number | null] {
  const b = p.bytes, at = L.TAIL + TAIL_JUMP;
  if (u8(b, at + 2) !== 0xa7 || u8(b, at) > 8 || u8(b, at + 1) > 8) return [null, null];
  const target = (m: number): number | null => {
    const v = u8(b, at + m) - 1;
    return v >= 0 && v !== 2 + m ? v : null;
  };
  return [target(0), target(1)];
}

/** Which of these features the project has anything stored for; empty for a stock project. */
export function hacksFeatures(p: Project): string[] {
  const found = new Set<string>();
  for (let track = 0; track < L.NTRACKS; track++) {
    if (readMutateSettings(p, track).drumMicroMoves) found.add("drum micro-step moves");
    for (let i = 0; i < L.PATTERNS_PER_TRACK; i++) {
      if (readPlayOrder(p, track, i)) found.add("play order");
      if (readArpeggiator(p, track, i)) found.add("arpeggiator");
      const mods = track < 4
        ? Array.from({ length: L.NSTEPS }, (_, s) => {
            const at = patternAt(track, i) + s * L.STEP;
            return noteStepMod(u8(p.bytes, at + 2), u8(p.bytes, at + 3));
          })
        : readDrumStepMods(p, track - 4, i) ?? [];
      for (const m of mods) {
        if (m.mutate) found.add("random-mutate");
        if (m.frequency > 1) found.add("step frequency");
        if (m.dynamics || m.microMoves) found.add("step dynamics");
      }
    }
  }
  const c = readHacksChains(p);
  if (c) {
    if ([c.current, ...c.scenes.map((s) => s.chains ?? [])].some((list) => list.some((x) => x !== null))) found.add("pattern-group chains");
    if (c.scenes.some((s) => s.repeats > 1)) found.add("scene repeats");
  }
  if (readExtraLanes(p)) found.add("extra automation lanes");
  if (readStepDrummer(p, 0) || readStepDrummer(p, 1)) found.add("step-drummer");
  if (readPatternMutate(p)) found.add("pattern mutate");
  if (readChainRules(p) && (c?.chainMode || c?.scenes.some((s) => s.chainMode))) found.add("per-pattern chain rules (RC builds)");
  if (readJumpTargets(p).some((t) => t !== null)) found.add("jump sequencer");
  return [...found].sort();
}
