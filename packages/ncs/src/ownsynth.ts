// CIRCUIT-HACKS' own synth of MIDI 1 / 2 as a project carries it, in bytes 8..39 of pattern settings
// the stock firmware does not read. Read-only; the bytes stay as they are.
//   0xC6 blocks: MIDI t's patterns 0..4 = the record's first 150 bytes, a 16-bit sum at 124..125
//                (0x5AC6 + bytes 0..123) (circuit-hacks-rc tools/projsyn.py:5-8, :118-128; sd_app.html projSynth)
//   0xCB / 0xCA: MIDI 2's pattern 5 + t = record bytes 142..170 (0xCB) or 150..170 (0xCA) (tools/wtui.py:16-18, :51-57)
//   0xC8 blocks: Synth t+1's patterns 0..7 = the 8-operator FM record, 224 of 240 bytes (tools/fm8store.py:9-11)
// Every block starts with its tag and track << 4 | block (0xCA / 0xCB: the track), so stray bytes are not read as data.
import * as P from "@circuit-desk/patch";
import * as L from "./layout.ts";
import type { Project } from "./project.ts";

const BYTE0 = 8, BLEN = 30, NB = 124;

export interface ProjectOwnSynth {
  track: 0 | 1;
  /** The record rebuilt as a 172-byte padding (bytes it does not carry are 0xFF). */
  pad: Uint8Array;
  /** The projsyn sum over bytes 0..123 matches. */
  sumOk: boolean;
  /** Which block carried bytes 142..170, if any. */
  extension: "0xCB" | "0xCA" | null;
  patch: P.OwnPatch;
  fm8: P.Fm8Record | null;
  /** The 8-operator FM record as stored (224 B), when it parses. */
  fm8Raw: Uint8Array | null;
}

function settingsAt(track: number, pattern: number): number {
  return L.notePatternOffset(track, pattern) + L.SETT + BYTE0;
}

/** MIDI 1 (0) or MIDI 2 (1)'s own synth saved in the project, or null when the project has none. */
export function readProjectOwnSynth(p: Project, track: 0 | 1): ProjectOwnSynth | null {
  const b = p.bytes;
  if (b.length < L.SESS_SIZE) return null;
  const img = new Uint8Array(5 * BLEN);
  for (let k = 0; k < 5; k++) {
    const o = settingsAt(2 + track, k);
    if (b[o] !== 0xc6 || b[o + 1] !== ((track << 4) | k)) return null;
    img.set(b.subarray(o + 2, o + 2 + BLEN), BLEN * k);
  }
  let s = 0x5ac6;
  for (let i = 0; i < NB; i++) s += img[i] ?? 0;
  const sumOk = (s & 0xffff) === ((img[NB] ?? 0) | ((img[NB + 1] ?? 0) << 8));
  const pad = new Uint8Array(P.OWN_PAD_LEN).fill(0xff);
  pad.set(img.subarray(0, NB));
  pad.set(img.subarray(NB + 2), NB + 2);

  let extension: ProjectOwnSynth["extension"] = null;
  const e = settingsAt(3, 5 + track);
  if (b[e + 1] === track && b[e] === 0xcb) { pad.set(b.subarray(e + 2, e + 2 + 29), 142); extension = "0xCB"; }
  else if (b[e + 1] === track && b[e] === 0xca) { pad.set(b.subarray(e + 2, e + 2 + 21), 150); extension = "0xCA"; }

  const patch = P.parseOwnPatch(pad);
  if (!patch) return null;

  let fm8: P.Fm8Record | null = null;
  let fm8Raw: Uint8Array | null = null;
  const rec = new Uint8Array(8 * BLEN);
  let all = true;
  for (let k = 0; k < 8 && all; k++) {
    const o = settingsAt(track, k);
    if (b[o] !== 0xc8 || b[o + 1] !== ((track << 4) | k)) all = false;
    else rec.set(b.subarray(o + 2, o + 2 + BLEN), BLEN * k);
  }
  if (all) fm8 = P.parseFm8Record(rec);
  if (fm8) fm8Raw = rec.slice(0, P.FM8_REC_LEN);
  return { track, pad, sumOk, extension, patch, fm8, fm8Raw };
}

/** Writes an own-synth record into a project's blocks, as CIRCUIT-HACKS does on a save. For test fixtures. */
export function writeProjectOwnSynthBlocks(bytes: Uint8Array, track: 0 | 1, pad: Uint8Array, fm8?: Uint8Array): void {
  const img = new Uint8Array(5 * BLEN).fill(0xff);
  img.set(pad.subarray(0, 150));
  let s = 0x5ac6;
  for (let i = 0; i < NB; i++) s += img[i] ?? 0;
  img[NB] = s & 0xff; img[NB + 1] = (s >> 8) & 0xff;
  for (let k = 0; k < 5; k++) {
    const o = settingsAt(2 + track, k);
    bytes[o] = 0xc6; bytes[o + 1] = (track << 4) | k;
    bytes.set(img.subarray(BLEN * k, BLEN * (k + 1)), o + 2);
  }
  const e = settingsAt(3, 5 + track);
  bytes[e] = 0xcb; bytes[e + 1] = track;
  bytes.set(pad.subarray(142, 171), e + 2);
  if (fm8) {
    const rec = new Uint8Array(8 * BLEN).fill(0xff);
    rec.set(fm8.subarray(0, Math.min(fm8.length, rec.length)));
    for (let k = 0; k < 8; k++) {
      const o = settingsAt(track, k);
      bytes[o] = 0xc8; bytes[o + 1] = (track << 4) | k;
      bytes.set(rec.subarray(BLEN * k, BLEN * (k + 1)), o + 2);
    }
  }
}
