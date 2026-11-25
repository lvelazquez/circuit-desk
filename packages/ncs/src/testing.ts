// Synthetic projects for tests. No real project data is used or stored in the repo.
import * as L from "./layout.ts";
import { blankProject } from "./blank.ts";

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
