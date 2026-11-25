// Writes CIRCUIT-HACKS' sequencer data as the firmware's own pads write it (circuit-hacks-rc, MIT,
// (c) 2026 Ghillermo; paths below are in that repository). Only layouts the published release
// candidates read (RC4 – RC4.16, tools/build_r416.py and its chain) are written; none of it is
// checked on a device by us (registry: `partial`). Each writer returns a new project, changes
// only the bytes named, and refreshes the CIRCUIT-HACKS section sums that matched (modlanes.ts).
//
// - Note step: byte 2 = random-mutate level, written whole (tools/mutate39.py c_mutpad); byte 3
//   bits 0-2 = frequency - 1, bits 4-6 = dynamics, the other bits kept (tools/stepmod.py c_rfset,
//   c_rfpad). The pads do nothing on a step without notes.
// - Drum step: byte at pattern + 0x88 + step; dynamics bits 0-2, frequency - 1 bits 3-5, mutate
//   bits 6-7 (tools/drumpat.py c_dqpad). The first value set marks the project "DQ" at tail + 998
//   and clears bytes 8..39 of all 32 drum patterns (c_dqmark): factory packs keep garbage there.
//   The pads do nothing on a step without a hit.
// - Play order (note and drum patterns): settings byte 7 = 1 fractal, 2 deconstructed, with the
//   direction set to forward (tools/playmode.py c_pmpspad); choosing a direction sets it to 0.
import * as L from "./layout.ts";
import { rcDrumStepMod, rcNoteStepMod, readDrumStepBytes, readPlayOrder, type PlayOrder, type RcStepMod } from "./hacks.ts";
import { keepSectionSums } from "./modlanes.ts";
import { readDrumPattern, readNotePattern, type Project } from "./project.ts";

const DRUM_STEP_BYTES = 0x88;
const TAIL_DRUM_MARK = 998;

export type StepModEdit = Partial<RcStepMod>;

function int(what: string, v: number, min: number, max: number): void {
  if (!Number.isInteger(v) || v < min || v > max) throw new RangeError(`${what} must be a whole number ${min}–${max}, got ${v}`);
}

function checkEdit(e: StepModEdit, mutateMax: number): void {
  if (e.frequency !== undefined) int("frequency", e.frequency, 1, 8);
  if (e.mutate !== undefined) int("random-mutate", e.mutate, 0, mutateMax);
  if (e.dynamics !== undefined) int("dynamics", e.dynamics, 0, 7);
}

const same = (a: RcStepMod, b: RcStepMod): boolean => a.frequency === b.frequency && a.mutate === b.mutate && a.dynamics === b.dynamics;
const isOff = (m: RcStepMod): boolean => same(m, { frequency: 1, mutate: 0, dynamics: 0 });

/** Sets any of a note step's frequency, random-mutate (0–7) and dynamics (0–7). Track 0–3, step 0–31. */
export function writeNoteStepMod(p: Project, track: number, pattern: number, step: number, e: StepModEdit): Project {
  int("track", track, 0, 3); int("pattern", pattern, 0, L.PATTERNS_PER_TRACK - 1); int("step", step, 0, L.NSTEPS - 1);
  checkEdit(e, 7);
  const at = L.notePatternOffset(track, pattern) + step * L.STEP;
  const was = rcNoteStepMod(p.bytes[at + 2] ?? 0, p.bytes[at + 3] ?? 0), now = { ...was, ...e };
  if (same(was, now)) return p;
  if (!isOff(now) && !readNotePattern(p, track, pattern).steps[step]!.units.some((u) => u.on)) throw new RangeError(`step ${step + 1} has no notes: add a note first`);
  const out = p.bytes.slice();
  if (now.mutate !== was.mutate) out[at + 2] = now.mutate;
  let b3 = out[at + 3] ?? 0;
  if (now.frequency !== was.frequency) b3 = (b3 & ~0x07) | (now.frequency - 1);
  if (now.dynamics !== was.dynamics) b3 = (b3 & ~0x70) | (now.dynamics << 4);
  out[at + 3] = b3;
  keepSectionSums(p, out);
  return { bytes: out };
}

/** Sets any of a drum step's frequency, random-mutate (0–3) and dynamics (0–7). Drum 0–3, step 0–31. */
export function writeDrumStepMod(p: Project, drum: number, pattern: number, step: number, e: StepModEdit): Project {
  int("drum", drum, 0, 3); int("pattern", pattern, 0, L.PATTERNS_PER_TRACK - 1); int("step", step, 0, L.NSTEPS - 1);
  checkEdit(e, 3);
  const marked = readDrumStepBytes(p, drum, pattern);
  const was = rcDrumStepMod(marked?.[step] ?? 0), now = { ...was, ...e };
  if (same(was, now)) return p;
  if (!isOff(now) && readDrumPattern(p, drum, pattern).steps[step]!.velocity === 0) throw new RangeError(`step ${step + 1} has no hit: add one first`);
  const out = p.bytes.slice();
  if (!marked) {
    out.set([0x44, 0x51], L.TAIL + TAIL_DRUM_MARK);
    for (let d = 0; d < 4; d++) {
      for (let i = 0; i < L.PATTERNS_PER_TRACK; i++) {
        const at = L.drumPatternOffset(d, i) + DRUM_STEP_BYTES;
        out.fill(0, at, at + L.NSTEPS);
      }
    }
  }
  out[L.drumPatternOffset(drum, pattern) + DRUM_STEP_BYTES + step] = now.dynamics | ((now.frequency - 1) << 3) | (now.mutate << 6);
  return { bytes: out };
}

/**
 * Gives pattern `pattern` of track 0–7 an own play order, or with null takes it away. An order sets
 * the stock's direction to forward, which is what a firmware without it then plays.
 */
export function writePlayOrder(p: Project, track: number, pattern: number, order: PlayOrder | null): Project {
  int("track", track, 0, 7); int("pattern", pattern, 0, L.PATTERNS_PER_TRACK - 1);
  if (order !== null && order !== "fractal" && order !== "deconstructed") throw new RangeError(`a play order is fractal or deconstructed, got ${String(order)}`);
  const sett = track < 4 ? L.notePatternOffset(track, pattern) + L.SETT : L.drumPatternOffset(track - 4, pattern) + L.DSETT;
  const was = p.bytes[sett + 7] ?? 0;
  // Off: only a byte that holds an order is cleared; other values are not ours.
  const byte = order === "fractal" ? 1 : order === "deconstructed" ? 2 : was === 1 || was === 2 ? 0 : was;
  if (order !== null && ((p.bytes[sett] ?? 0) > 31 || (p.bytes[sett + 1] ?? 0) > (p.bytes[sett] ?? 0))) throw new RangeError("the pattern's first and last step are not usable");
  if (byte === was && (order === null || readPlayOrder(p, track, pattern) === order && p.bytes[sett + 3] === 0)) return p;
  const out = p.bytes.slice();
  out[sett + 7] = byte;
  if (order !== null) out[sett + 3] = 0;
  keepSectionSums(p, out);
  return { bytes: out };
}
