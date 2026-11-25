// What an edit owes CIRCUIT-HACKS' sections after the stock part (see TRAILER_FIELDS in registry.ts).
// Each section is tied to stock data by a sum, and holds per-pattern lanes the firmware moves with a
// pattern copy or clear (circuit-hacks-rc tools/xlanes.py c_xlcp / c_xlclr, tools/m2lanes.py
// c_m2cp / c_m2cl). Only a section whose sum matched before the edit is touched: one that did not
// has already been dropped by the device, and stays as it is. Alpha 7 layouts, untested on a device.
import * as L from "./layout.ts";
import { readTrailer, type Project, type Trailer } from "./project.ts";

const SECTIONS: readonly { key: "extraLanes" | "sceneChains" | "macro2Lanes"; sumAt: number }[] = [
  { key: "extraLanes", sumAt: L.SESS_SIZE + L.XLN1_SUM_AT },
  { key: "sceneChains", sumAt: L.SCN3_AT + L.SCN3_SUM_AT },
  { key: "macro2Lanes", sumAt: L.M2L_AT + L.M2L_SUM_AT },
];

const view = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** Writes into `after` the new sum of every section whose sum matched in `before`. */
export function keepSectionSums(before: Project, after: Uint8Array): void {
  const was = readTrailer(before), now: Trailer = readTrailer({ bytes: after });
  for (const { key, sumAt } of SECTIONS) {
    const sum = now[key];
    if (was[key]?.sumMatches && sum) view(after).setUint32(sumAt, sum.computedSum, true);
  }
}

/** One pattern's lanes in a section: its block of data and its bit in the section's bitmap. */
interface LaneBlock {
  at: number;
  size: number;
  bitmapAt: number;
  bit: number;
  /** Where the block's lane values start (the bytes before it are destination codes). */
  valuesFrom: number;
}

const XLN1_BLOCK = L.XLN1_DATA / 16;
const XLN1_CODES = 25;

/** The lanes of pattern `index` of track 0–7 as the device would load them, or null when it has no such section. */
function laneBlock(p: Project, track: number, index: number): LaneBlock | null {
  const t = readTrailer(p), v = view(p.bytes);
  const block = (track % 2) * L.PATTERNS_PER_TRACK + index;
  if (track < 2) {
    const at = L.M2L_AT;
    if (!t.macro2Lanes?.sumMatches || v.getUint16(at + 4, true) !== 1 || v.getUint32(at + 8, true) !== L.M2L_DATA) return null;
    return { at: at + L.M2L_HEADER + block * L.M2L_BLOCK, size: L.M2L_BLOCK, bitmapAt: at + 6, bit: block, valuesFrom: 0 };
  }
  if (track < 4) {
    const at = L.SESS_SIZE;
    if (!t.extraLanes?.sumMatches || p.bytes.length < at + L.XLN1_HEADER + L.XLN1_DATA) return null;
    if (v.getUint16(at + 4, true) !== 1 || v.getUint32(at + 12, true) !== L.XLN1_DATA) return null;
    return { at: at + L.XLN1_HEADER + block * XLN1_BLOCK, size: XLN1_BLOCK, bitmapAt: at + 6, bit: block, valuesFrom: XLN1_CODES };
  }
  return null;
}

const holds = (b: Uint8Array, l: LaneBlock): boolean => ((view(b).getUint16(l.bitmapAt, true) >> l.bit) & 1) === 1;

function mark(b: Uint8Array, l: LaneBlock, on: boolean): void {
  const v = view(b), bits = v.getUint16(l.bitmapAt, true);
  v.setUint16(l.bitmapAt, on ? bits | (1 << l.bit) : bits & ~(1 << l.bit), true);
}

/** True when the pattern has CIRCUIT-HACKS lanes with a value in them. */
export function hasModLanes(p: Project, track: number, index: number): boolean {
  const l = laneBlock(p, track, index);
  return !!l && holds(p.bytes, l) && p.bytes.subarray(l.at + l.valuesFrom, l.at + l.size).some((v) => v !== 0xff);
}

/** Leaves pattern `index` of track 0–7 without CIRCUIT-HACKS lanes in `after` (`before` says what the file holds). */
export function clearModLanes(before: Project, after: Uint8Array, track: number, index: number): void {
  const l = laneBlock(before, track, index);
  if (!l || !holds(before.bytes, l)) return;
  // Macros 2: 0xFF = no value. An extra-lanes block starts with destination codes: only its bit goes, as the firmware does.
  if (l.valuesFrom === 0) after.fill(0xff, l.at, l.at + l.size);
  mark(after, l, false);
}

/** Gives pattern `toIndex` of `toTrack` in `after` the lanes of the source pattern, or none when it has none. */
export function copyModLanes(before: Project, after: Uint8Array, fromTrack: number, fromIndex: number, toTrack: number, toIndex: number): void {
  const from = laneBlock(before, fromTrack, fromIndex), to = laneBlock(before, toTrack, toIndex);
  if (!from || !to) return;
  if (!holds(before.bytes, from)) return clearModLanes(before, after, toTrack, toIndex);
  after.set(before.bytes.subarray(from.at, from.at + from.size), to.at);
  mark(after, to, true);
}
