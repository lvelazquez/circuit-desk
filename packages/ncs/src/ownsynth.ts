// CIRCUIT-HACKS' own synth of MIDI 1 / 2 as a project carries it, in bytes 8..39 of pattern settings
// the stock firmware does not read. Written only as whole records (a patch, or none), never field by field.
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

// ── Writing ──────────────────────────────────────────────────────────────────────────────────
// What the firmware's save writes (circuit-hacks-rc, paths in that repository):
//   0xC6: tools/projsyn.py:157-167 (c_ysput): 5 x (0xC6, t << 4 | k, 30 bytes of the padding's 0..149,
//         its sum 0x5AC6 + bytes 0..123 at 124..125)
//   0xCB: tools/wtui.py:425-437 (c_wtsave, after use_pj2, :55-59): (0xCB, t, padding 142..170); byte 31 stays
//   0xC8: tools/fm8store.py:167-176 (c_fsprj): 8 x (0xC8, t << 4 | k, 30 bytes of the 240-byte FM image)
// The card app's setProjOwn (tools/sd_app.html:1073-1085) writes the same 0xC6 / 0xC8 bytes but the older
// 0xCA block, which drops padding 142..149 and 163..170; the firmware's own format is followed here.

const WT_TAG = 0xcb, WT_TAG_OLD = 0xca;
/** Padding bytes the 0xCB block carries. */
const WT_FROM = 142, WT_TO = 171;
const IMG_LEN = 5 * BLEN, FM_IMG_LEN = 8 * BLEN;

interface Block { at: number; tags: readonly number[]; id: number }

/** Every block that can hold MIDI `track`'s own synth: where (settings byte 8), which tags, which index byte. */
function blocksOf(track: 0 | 1): { patch: Block[]; wavetable: Block; fm8: Block[] } {
  return {
    patch: Array.from({ length: 5 }, (_, k) => ({ at: settingsAt(2 + track, k), tags: [0xc6], id: (track << 4) | k })),
    wavetable: { at: settingsAt(3, 5 + track), tags: [WT_TAG, WT_TAG_OLD], id: track },
    fm8: Array.from({ length: 8 }, (_, k) => ({ at: settingsAt(track, k), tags: [0xc8], id: (track << 4) | k })),
  };
}

function checkTarget(bytes: Uint8Array, track: number): void {
  if (track !== 0 && track !== 1) throw new RangeError(`MIDI track index must be 0 or 1, got ${track}`);
  if (bytes.length < L.SESS_SIZE) throw new RangeError("not a whole project");
}

function putBlock(bytes: Uint8Array, at: number, tag: number, id: number, data: Uint8Array): void {
  bytes[at] = tag; bytes[at + 1] = id;
  bytes.set(data, at + 2);
}

/**
 * Writes a patch (the 172-byte record, and its 224-byte 8-operator FM record when it has one) as MIDI
 * `track`'s own synth, **in place**, as the firmware saves one. Without a usable FM record the 0xC8 blocks
 * are left as they are (sd_app.html:1080-1082): the device reads them only for a version 3 FM block.
 */
export function writeProjectOwnSynthBlocks(bytes: Uint8Array, track: 0 | 1, pad: Uint8Array, fm8?: Uint8Array | null): void {
  checkTarget(bytes, track);
  const patch = pad.length === P.OWN_PAD_LEN ? P.parseOwnPatch(pad) : null;
  if (patch?.state !== "ok") throw new RangeError(`not an own-synth record: ${P.OWN_PAD_LEN} bytes with "CTM1" and its sum`);
  const at = blocksOf(track);

  const img = pad.slice(0, IMG_LEN);
  let s = 0x5ac6;
  for (let i = 0; i < NB; i++) s += img[i] ?? 0;
  img[NB] = s & 0xff; img[NB + 1] = (s >> 8) & 0xff;
  at.patch.forEach((b, k) => putBlock(bytes, b.at, 0xc6, b.id, img.subarray(BLEN * k, BLEN * (k + 1))));
  putBlock(bytes, at.wavetable.at, WT_TAG, at.wavetable.id, pad.subarray(WT_FROM, WT_TO));

  if (fm8 && patch.fm.state === "ok" && patch.fm.version === 3 && P.parseFm8Record(fm8)?.state === "ok") {
    const rec = new Uint8Array(FM_IMG_LEN);                 // bytes 224..239 are never read; 0 as sd_app.html writes them
    rec.set(fm8.subarray(0, P.FM8_REC_LEN));
    at.fm8.forEach((b, k) => putBlock(bytes, b.at, 0xc8, b.id, rec.subarray(BLEN * k, BLEN * (k + 1))));
  }
}

/**
 * Removes MIDI `track`'s own synth, **in place**: the tag byte of each of its blocks becomes 0 (as
 * sd_app.html:1084 clears one), so no reader takes them; the bytes behind the tags stay. Blocks whose
 * tag or index is not this track's are not touched. A device then loading the project keeps the sound it had
 * (projsyn.py:15).
 */
export function clearProjectOwnSynthBlocks(bytes: Uint8Array, track: 0 | 1): void {
  checkTarget(bytes, track);
  const at = blocksOf(track);
  for (const b of [...at.patch, at.wavetable, ...at.fm8]) {
    if (b.tags.includes(bytes[b.at] ?? 0) && bytes[b.at + 1] === b.id) bytes[b.at] = 0;
  }
}

/** "MIDI 1 own synth" when the file offset lies in a block that holds one, else null. */
export function ownSynthBlockAt(offset: number): string | null {
  for (const track of [0, 1] as const) {
    const at = blocksOf(track);
    if ([...at.patch, at.wavetable, ...at.fm8].some((b) => offset >= b.at && offset < b.at + 2 + BLEN)) return `MIDI ${track + 1} own synth`;
  }
  return null;
}
