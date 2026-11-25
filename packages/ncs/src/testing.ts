// Synthetic projects for tests. No real project data is used or stored in the repo.
import * as P from "@circuit-desk/patch";
import * as L from "./layout.ts";
import { blankProject } from "./blank.ts";
import { writeProjectOwnSynthBlocks } from "./ownsynth.ts";

/** A small deterministic generator, so fixtures are the same on every run. */
export function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s >>> 24;
  };
}

export { blankProject };

/** A project where every byte after the header is pseudo-random: the worst case for losing data. */
export function noisyProject(seed: number): Uint8Array {
  const b = blankProject("Noise");
  const next = prng(seed);
  for (let i = L.TEMPO_AT; i < L.SESS_SIZE; i++) b[i] = next();
  return b;
}

/** Appends the two CIRCUIT-HACKS sections (extra lanes, scene rules) with a correct lane checksum. */
export function withModTrailer(stock: Uint8Array, seed: number): Uint8Array {
  const sceneRulesSize = 16 + 564;
  const b = new Uint8Array(L.SCN3_AT + sceneRulesSize);
  b.set(stock);
  const next = prng(seed);
  for (let i = L.SESS_SIZE; i < b.length; i++) b[i] = next();
  const v = new DataView(b.buffer);
  "XLN1".split("").forEach((c, i) => { b[L.SESS_SIZE + i] = c.charCodeAt(0); });
  "SCN3".split("").forEach((c, i) => { b[L.SCN3_AT + i] = c.charCodeAt(0); });
  let sum = 0;
  for (let i = L.MIDI0; i < L.MIDI0 + 16 * L.PAT; i += 4) sum = (sum + v.getUint32(i, true)) >>> 0;
  v.setUint32(L.SESS_SIZE + L.XLN1_SUM_AT, sum, true);
  return b;
}

/** CIRCUIT-HACKS' arpeggiator blocks ("ARP1", "ARM1") with one pattern's setting and modifiers. */
export function setArp(b: Uint8Array, track: number, pattern: number, setting: number, modifiers = 0): void {
  for (const [offset, mark, value] of [[280, "ARP1", setting], [320, "ARM1", modifiers]] as const) {
    const at = L.TAIL + offset;
    for (let i = 0; i < 4; i++) b[at + i] = mark.charCodeAt(i);
    b[at + 5 + track * 8 + pattern] = value;
    b[at + 4] = b.subarray(at + 5, at + 37).reduce((s, v) => s + v, 0x5a) & 0xff;
  }
}

/** CIRCUIT-HACKS' chain block at the start of the tail ("CTC1"). */
export function setChains(b: Uint8Array, o: { live?: number; sceneModes?: number[]; repeats?: number[] }): void {
  const t = L.TAIL;
  "CTC1".split("").forEach((c, i) => { b[t + i] = c.charCodeAt(0); });
  b[t + 5] = o.live ?? 0;
  for (let e = 0; e < L.NSCENES; e++) { b[t + 8 + e] = o.sceneModes?.[e] ?? 0; b[t + 24 + e] = o.repeats?.[e] ?? 1; }
  b[t + 4] = (b.subarray(t + 5, t + 48).reduce((s, v) => s + v, 0) ^ 0x5a) & 0xff;
}

/** The project with an "SCN3" section: chain words by track, for now and for saved scenes. */
export function withScn3(stock: Uint8Array, o: { current?: Record<number, number>; scenes?: Record<number, Record<number, number>> }): Uint8Array {
  const b = new Uint8Array(L.SCN3_AT + 16 + 564);
  b.set(stock);
  const v = new DataView(b.buffer);
  "SCN3".split("").forEach((c, i) => { b[L.SCN3_AT + i] = c.charCodeAt(0); });
  let sum = 0;
  for (let i = L.SCENE0; i < L.SCENE0 + L.NSCENES * L.SCENE_SIZE; i += 4) sum = (sum + v.getUint32(i, true)) >>> 0;
  v.setUint16(L.SCN3_AT + 4, 3, true);
  v.setUint32(L.SCN3_AT + 8, 564, true);
  v.setUint32(L.SCN3_AT + 12, sum, true);
  const data = L.SCN3_AT + 16;
  const put = (mask: number, words: number, chains: Record<number, number>): void => {
    for (const [t, word] of Object.entries(chains)) {
      b[mask] = (b[mask] ?? 0) | (1 << Number(t));
      v.setUint32(words + 4 * Number(t), word >>> 0, true);
    }
  };
  put(data, data + 4, o.current ?? {});
  let bitmap = 0;
  for (const [e, chains] of Object.entries(o.scenes ?? {})) {
    bitmap |= 1 << Number(e);
    put(data + 36 + Number(e), data + 52 + 32 * Number(e), chains);
  }
  v.setUint16(L.SCN3_AT + 6, bitmap, true);
  return b;
}

/**
 * The project with an "XLN1" section tied to its MIDI patterns: per block (MIDI track × 8 + pattern),
 * slots of a code and its [step, half, value] points. Call it after the patterns are written.
 */
export function withXln1(stock: Uint8Array, blocks: Record<number, { code: number; points: [number, number, number][] }[]>): Uint8Array {
  const b = new Uint8Array(L.SESS_SIZE + L.XLN1_HEADER + L.XLN1_DATA);
  b.set(stock.subarray(0, L.SESS_SIZE));
  const v = new DataView(b.buffer), at = L.SESS_SIZE, size = L.XLN1_DATA / 16;
  "XLN1".split("").forEach((c, i) => { b[at + i] = c.charCodeAt(0); });
  let sum = 0, bitmap = 0;
  for (let i = L.MIDI0; i < L.MIDI0 + 16 * L.PAT; i += 4) sum = (sum + v.getUint32(i, true)) >>> 0;
  for (const [block, slots] of Object.entries(blocks)) {
    bitmap |= 1 << Number(block);
    const from = at + L.XLN1_HEADER + Number(block) * size;
    b.fill(0xff, from + 25, from + size);
    slots.forEach((slot, k) => {
      b[from + k] = slot.code;
      for (const [step, half, value] of slot.points) b[from + 25 + k * 64 + 2 * step + half] = value;
    });
  }
  v.setUint16(at + 4, 1, true);
  v.setUint16(at + 6, bitmap, true);
  v.setUint32(at + L.XLN1_SUM_AT, sum, true);
  v.setUint32(at + 12, L.XLN1_DATA, true);
  return b;
}

/**
 * The project with CIRCUIT-HACKS Alpha 7.42's "M2L1" section (Macros 2 lanes) tied to its Synth
 * patterns: per block (synth × 8 + pattern), [knob, step, half, value] points. It keeps whatever
 * the file already holds before it. Call it after the patterns are written.
 */
export function withMacro2Lanes(stock: Uint8Array, blocks: Record<number, [number, number, number, number][]>): Uint8Array {
  const at = L.M2L_AT, data = at + L.M2L_HEADER;
  const b = new Uint8Array(Math.max(stock.length, data + L.M2L_DATA));
  b.set(stock);
  const v = new DataView(b.buffer);
  "M2L1".split("").forEach((c, i) => { b[at + i] = c.charCodeAt(0); });
  b.fill(0xff, data, data + L.M2L_DATA);
  let bitmap = 0;
  for (const [block, points] of Object.entries(blocks)) {
    bitmap |= 1 << Number(block);
    for (const [knob, step, half, value] of points) b[data + Number(block) * L.M2L_BLOCK + knob * 64 + 2 * step + half] = value;
  }
  let sum = 0;
  for (let i = L.SYNTH0; i < L.SYNTH0 + 16 * L.PAT; i += 4) sum = (sum + v.getUint32(i, true)) >>> 0;
  v.setUint16(at + 4, 1, true);
  v.setUint16(at + 6, bitmap, true);
  v.setUint32(at + 8, L.M2L_DATA, true);
  v.setUint32(at + L.M2L_SUM_AT, sum, true);
  return b;
}

/** MIDI 1 (0) or 2 (1) with its own synth on and the step-drummer, with the "PV" block of its second row. */
export function setStepDrummer(
  b: Uint8Array, track: 0 | 1, o: { destination: number; page2?: number; pitchVelocity?: boolean; pad?: (pad: Uint8Array) => void },
): void {
  const pad = P.initOwnPatchBytes();
  pad[4] = pad[4]! | 1;
  pad[5] = 1 | (o.destination << 1);
  o.pad?.(pad);
  P.sealOwnPatch(pad);
  writeProjectOwnSynthBlocks(b, track, pad);
  const at = L.TAIL + 988;
  b[at] = 0x50;
  b[at + 1] = 0x56;
  b[at + 2 + track] = (o.pitchVelocity ? 0x80 : 0) | (o.page2 === undefined ? 0 : 0x08 | o.page2);
  b[at + 6] = b[at + 2]! ^ b[at + 3]! ^ b[at + 4]! ^ b[at + 5]! ^ 0x5a;
}
