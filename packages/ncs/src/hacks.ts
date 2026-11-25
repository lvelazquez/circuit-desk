// What the CIRCUIT-HACKS firmware's sequencer features store in a project file. Read-only: nothing
// here writes project bytes. A stock firmware ignores all of it.
//
// The layouts are those of the newest builds (circuit-hacks-rc, MIT, (c) 2026 Ghillermo; paths
// below are in that repository). Older betas gave some of these bytes other meanings; those are
// not decoded. Data in a project's tail can be garbage (factory packs), so every block there needs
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
import * as L from "./layout.ts";
import type { Project } from "./project.ts";

/** Tracks are 0–7: Synth 1, Synth 2, MIDI 1, MIDI 2, Drum 1–4. */
const TAIL_FACTOR = 536;
const TAIL_ARP = 280;
const TAIL_ARP_MODS = 320;
const TAIL_DRUM_MARK = 998;
const DRUM_STEP_BYTES = 0x88;
const SCN3_HEADER = 16;
const SCN3_DATA = 564;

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
const ARP_ORDERS: readonly ArpOrder[] = ["up", "down", "pingpong", "random", "fractal", "deconstructed"];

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
  const sum = (b.subarray(t + 5, t + 48).reduce((s, v) => s + v, 0) ^ 0x5a) & 0xff;
  const ctc = hasMark(b, t, "CTC1") && sum === u8(b, t + 4);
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
  return [...found].sort();
}
