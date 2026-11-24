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
