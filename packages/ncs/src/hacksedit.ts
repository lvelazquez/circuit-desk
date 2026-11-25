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
// - Arpeggiator (note tracks): a byte per track and pattern in two tail blocks of 4 mark bytes, a
//   checksum (0x5A + the data) and 32 bytes: "ARP1" at tail + 280 (bit 7 on, bits 0-2 order, bits
//   3-6 rate) and "ARM1" at tail + 320 (the modifiers, settable only while on). A block that is not
//   whole is started again, zeroed (tools/arp.py c_arset / c_armset / c_arpspad).
// - Chain rules of the release candidates (not the pattern groups of Beta 5.59+ / Alpha 7): settings
//   bytes 4..6 of a pattern = times 1–8, B + 1, C + 1 or 0; and "CTC1" at the start of the tail:
//   a checksum ((sum of bytes 5..47) ^ 0x5A), chain mode, 16 scene flags at + 8, 16 scene repeats
//   at + 24 (tools/patchain.py c_pcpad, c_pcfix, c_pcmode, c_pcssave, c_pcsumv; :183 checksum).
import * as L from "./layout.ts";
import { rcDrumStepMod, rcNoteStepMod, readDrumStepBytes, readPlayOrder, ARP_ORDERS, chainRulesBlocked, readChainFlags, readPatternRule, type Arpeggiator, type ChainRule, type PlayOrder, type RcStepMod } from "./hacks.ts";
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

export type ArpEdit = Partial<Arpeggiator & { on: boolean }>;

/** Sets byte `index` of a signed 32-byte tail block in `out`, as c_arset does: the block made if it is not whole. */
function setTailByte(out: Uint8Array, offset: number, mark: string, index: number, change: (v: number) => number): void {
  const at = L.TAIL + offset, data = out.subarray(at + 5, at + 37);
  const sum = (): number => data.reduce((s, v) => s + v, 0x5a) & 0xff;
  const whole = [...mark].every((c, i) => out[at + i] === c.charCodeAt(0)) && sum() === out[at + 4];
  const was = whole ? data[index]! : 0, now = change(was);
  if (now === was) return;
  if (!whole) {
    out.set([...mark].map((c) => c.charCodeAt(0)), at);
    data.fill(0);
  }
  data[index] = now;
  out[at + 4] = sum();
}

/**
 * Changes the arpeggiator of note track 0–3's pattern. Only the named settings change. The
 * modifiers (spread, octave moves, groove, reset) can be set only while it is on, as on the device.
 */
export function writeArpeggiator(p: Project, track: number, pattern: number, e: ArpEdit): Project {
  int("track", track, 0, 3); int("pattern", pattern, 0, L.PATTERNS_PER_TRACK - 1);
  if (e.order !== undefined && !ARP_ORDERS.includes(e.order)) throw new RangeError(`arpeggiator order is one of ${ARP_ORDERS.join(", ")}`);
  if (e.rate !== undefined && e.rate !== null) int("arpeggiator rate", e.rate, 0, 7);
  const mods = (["spread", "octaveEvery", "groove", "reset"] as const).map((key, k) => {
    const v = e[key];
    if (v !== undefined) int(`arpeggiator ${key}`, v, 0, 3);
    return { v, shift: 2 * k };
  });
  const out = p.bytes.slice(), index = track * L.PATTERNS_PER_TRACK + pattern;
  let on = false;
  setTailByte(out, 280, "ARP1", index, (was) => {
    let v = was;
    if (e.on !== undefined) v = e.on ? v | 0x80 : v & 0x7f;
    if (e.order !== undefined) v = (v & ~0x07) | ARP_ORDERS.indexOf(e.order);
    if (e.rate !== undefined) v = (v & ~0x78) | ((e.rate === null ? 0 : e.rate + 1) << 3);
    on = (v & 0x80) !== 0;
    return v;
  });
  // Unchanged bytes leave `on` as the block says; without a whole block it is off.
  if (mods.some((m) => m.v !== undefined)) {
    if (!on) throw new RangeError("turn the arpeggiator on first: its modifiers are set only while it is on");
    setTailByte(out, 320, "ARM1", index, (was) => mods.reduce((v, m) => (m.v === undefined ? v : (v & ~(3 << m.shift)) | (m.v << m.shift)), was));
  }
  return out.every((v, i) => v === p.bytes[i]) ? p : { bytes: out };
}

const CTC_SUM = 4, CTC_MODE = 5, CTC_FLAGS = 8, CTC_REPEATS = 24, CTC_END = 48;
const ctcSum = (b: Uint8Array): number => (b.subarray(L.TAIL + CTC_MODE, L.TAIL + CTC_END).reduce((s, v) => s + v, 0) ^ 0x5a) & 0xff;
const ctcWhole = (b: Uint8Array): boolean => [..."CTC1"].every((c, i) => b[L.TAIL + i] === c.charCodeAt(0)) && ctcSum(b) === b[L.TAIL + CTC_SUM];

/** Makes a block that is not whole into an empty one, as c_pcfix does: mode off, no scene flag, every scene once. */
function fixCtc(out: Uint8Array): void {
  if (ctcWhole(out)) return;
  const t = L.TAIL;
  out.set([..."CTC1"].map((c) => c.charCodeAt(0)), t);
  out.fill(0, t + CTC_MODE, t + CTC_END);
  out.fill(1, t + CTC_REPEATS, t + CTC_REPEATS + L.NSCENES);
  out[t + CTC_SUM] = ctcSum(out);
}

function setCtc(out: Uint8Array, at: number, v: number): void {
  fixCtc(out);
  out[L.TAIL + at] = v;
  out[L.TAIL + CTC_SUM] = ctcSum(out);
}

function allowRules(p: Project): void {
  const why = chainRulesBlocked(p);
  if (why) throw new RangeError(`chain rules cannot be written: ${why}`);
}

/** Gives pattern `pattern` of track 0–7 a chain rule (b and c are patterns 0–7), or with null removes its rule. */
export function writeChainRule(p: Project, track: number, pattern: number, rule: ChainRule | null): Project {
  int("track", track, 0, 7); int("pattern", pattern, 0, L.PATTERNS_PER_TRACK - 1);
  if (rule) {
    int("times", rule.times, 1, 8); int("jump pattern", rule.b, 0, 7);
    if (rule.c !== null) int("second jump pattern", rule.c, 0, 7);
    if (rule.b === pattern) throw new RangeError("a pattern cannot jump to itself first");
  }
  allowRules(p);
  const was = readPatternRule(p, track, pattern);
  if (was?.times === rule?.times && was?.b === rule?.b && was?.c === rule?.c) return p;
  const at = (track < 4 ? L.notePatternOffset(track, pattern) + L.SETT : L.drumPatternOffset(track - 4, pattern) + L.DSETT) + 4;
  const out = p.bytes.slice();
  out.set(rule ? [rule.times, rule.b + 1, rule.c === null ? 0 : rule.c + 1] : [0, 0, 0], at);
  if (rule) fixCtc(out);
  keepSectionSums(p, out);
  return { bytes: out };
}

/** The project's chain mode: on, every track follows the rules. */
export function writeChainMode(p: Project, on: boolean): Project {
  allowRules(p);
  if (readChainFlags(p).chainMode === on) return p;
  const out = p.bytes.slice();
  setCtc(out, CTC_MODE, on ? 0xff : 0);
  return { bytes: out };
}

/** Whether scene 0–15 follows the rules, and how many times (1–8) it plays before the next one. */
export function writeSceneChainSettings(p: Project, scene: number, e: { chainMode?: boolean; repeats?: number }): Project {
  int("scene", scene, 0, L.NSCENES - 1);
  if (e.repeats !== undefined) int("repeats", e.repeats, 1, 8);
  allowRules(p);
  const was = readChainFlags(p).scenes[scene]!;
  const out = p.bytes.slice();
  if (e.chainMode !== undefined && e.chainMode !== was.chainMode) setCtc(out, CTC_FLAGS + scene, e.chainMode ? 0xff : 0);
  if (e.repeats !== undefined && e.repeats !== was.repeats) setCtc(out, CTC_REPEATS + scene, e.repeats);
  return out.every((v, i) => v === p.bytes[i]) ? p : { bytes: out };
}
