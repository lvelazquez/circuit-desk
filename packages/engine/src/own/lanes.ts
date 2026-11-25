// MIDI 1 / 2's knob lanes drive the own synth's "sequenceable knobs". The arranger sends the lanes as
// the default MIDI template's CCs; this turns one back into the code it moves and its value.
// Default codes: circuit-hacks-rc tools/vcf21.py:141 KNOB_CODES_D (MIT, (c) 2026 Ghillermo); a patch
// that reassigns page 4 carries its own list.
import { OWN_PARAMS, parseOwnPatch } from "@circuit-desk/patch";
import { isSignedSend } from "./params.ts";

export const OWN_LANE_CODES: readonly number[] = [17, 8, 15, 3, 1, 2, 11, 9];

/** The code of each of the 8 lanes for this record. */
export function laneCodes(pad: Uint8Array): readonly number[] {
  const p = parseOwnPatch(pad);
  if (!p || p.page4.state !== "ok") return OWN_LANE_CODES;
  return OWN_LANE_CODES.map((d, k) => { const c = p.page4.codes[k] ?? 0; return c >= 1 && c <= OWN_PARAMS.length ? c : c === 0 ? 0 : d; });
}

/** A lane value 0..127 in the code's own range: bipolar codes are centred on 64. */
export function laneValue(code: number, v: number): number {
  const q = isSignedSend(code) ? { min: -64, max: 63 } : OWN_PARAMS[code - 1]!;
  return Math.max(q.min, Math.min(q.max, q.min < 0 ? v - 64 : v));
}
