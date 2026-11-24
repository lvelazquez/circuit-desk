// Recording: notes and knob moves played in, turned into what a pattern stores. Pure: the caller
// turns event times into positions (in steps) and writes the result through the project service.
//
// The device's grid: a step holds up to 6 notes, each starting on one of the step's 6 sixths
// (micro-step offset 0–5) and lasting 1–96 sixths (gate). Automation lanes hold 6 points a step.
// Two ways in:
// - a take (record while the pattern plays): positions come from the playhead, unwrapped across
//   loops, and wrap into the pattern (`mergeTake`, `mergeLanes`);
// - a capture (Ableton Move style): what was played without recording is kept in an `InputBuffer`,
//   and `capture` turns the last bars of it into a 16- or 32-step pattern.
import { DEFAULT_CHANNELS, deviceCc, laneTarget } from "@circuit-desk/export";
import { DEFAULT_TEMPLATE_CCS } from "@circuit-desk/ncs";

/** Points (sixths) per step. */
export const MICROS = 6;
/** The longest gate, in sixths of a step (16 steps). */
export const MAX_GATE = 96;
/** Notes a step holds (the format's unit limit). */
export const STEP_NOTES = 6;
/** Steps a pattern holds, and points an automation lane holds. */
export const PATTERN_STEPS = 32;
export const LANE_POINTS = PATTERN_STEPS * MICROS;

/** A MIDI message at a time: a position in steps for a take, milliseconds in the capture buffer. */
export interface MidiIn { at: number; bytes: readonly number[] }

/** A played note, from its note-on to its note-off. */
export interface Played { pitch: number; velocity: number; start: number; end: number }
/** A knob move on an automation lane (0-based). */
export interface PlayedCc { at: number; lane: number; value: number }

/** A note as a step stores it: `note` is the stored pitch, gate and micro in sixths of a step. */
export interface StepNote { note: number; velocity: number; gate: number; micro: number }

export type RecordMode = "replace" | "overdub";

const mod = (a: number, n: number): number => ((a % n) + n) % n;
const isOn = (b: readonly number[]): boolean => ((b[0] ?? 0) & 0xf0) === 0x90 && (b[2] ?? 0) > 0;
const isOff = (b: readonly number[]): boolean => ((b[0] ?? 0) & 0xf0) === 0x80 || (((b[0] ?? 0) & 0xf0) === 0x90 && (b[2] ?? 0) === 0);

/**
 * Pairs note-ons with note-offs (a note-on with velocity 0 is a note-off), in time order. A note
 * played again while it sounds ends the first; notes still held end at `end`. Channels are not
 * told apart: everything played goes to the one track being recorded.
 */
export function playedNotes(events: readonly MidiIn[], end: number): Played[] {
  const out: Played[] = [];
  const held = new Map<number, Played>();
  for (const e of [...events].sort((a, b) => a.at - b.at)) {
    const pitch = e.bytes[1] ?? -1;
    if (pitch < 0 || pitch > 127) continue;
    if (isOn(e.bytes)) {
      const prev = held.get(pitch);
      if (prev) { prev.end = e.at; out.push(prev); }
      held.set(pitch, { pitch, velocity: e.bytes[2]! & 127, start: e.at, end: e.at });
    } else if (isOff(e.bytes)) {
      const n = held.get(pitch);
      if (n) { n.end = e.at; out.push(n); held.delete(pitch); }
    }
  }
  for (const n of held.values()) { n.end = Math.max(n.start, end); out.push(n); }
  return out.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}

/**
 * The automation lane (0-based) an incoming CC records to on track `t` (0–3), or null when the
 * mapping is not known. The same CCs playback sends (packages/export deviceCc, ncs lanes.ts):
 * - Synth 1/2: macros 1–8 are CC 80–87 (any channel, so any controller can play them); level,
 *   pan and the reverb and delay sends only on the Circuit's project channel 16, where it sends them.
 * - MIDI 1/2: knobs 1–8 are the default MIDI template's CCs (1, 2, 5, 11, 12, 13, 71, 74), any
 *   channel. Their level, pan and send lanes have no CC.
 * - Drum tracks are not recorded.
 */
export function ccLane(t: number, channel: number, cc: number): number | null {
  if (t < 0 || t > 3) return null;
  if (t >= 2) {
    const k = DEFAULT_TEMPLATE_CCS.indexOf(cc as (typeof DEFAULT_TEMPLATE_CCS)[number]);
    return k >= 0 ? k : null;
  }
  if (cc >= 80 && cc <= 87) return cc - 80;
  for (let lane = 8; lane < 12; lane++) {
    const what = laneTarget(t, lane);
    const to = what ? deviceCc(t, what.target, what.index, DEFAULT_CHANNELS) : undefined;
    if (to && to.cc === cc && to.channel === (channel & 15)) return lane;
  }
  return null;
}

/** Knob moves among `events` that map to a lane of track `t` (see `ccLane`); other CCs are left out. */
export function playedCcs(events: readonly MidiIn[], t: number): PlayedCc[] {
  return events.flatMap((e) => {
    if (((e.bytes[0] ?? 0) & 0xf0) !== 0xb0 || e.bytes.length < 3) return [];
    const lane = ccLane(t, (e.bytes[0] ?? 0) & 15, e.bytes[1]!);
    return lane === null ? [] : [{ at: e.at, lane, value: e.bytes[2]! & 127 }];
  });
}

/** Where a note lands in a pattern of `length` steps: its step (0-based, wrapped), micro and gate. */
export function quantise(p: Played, length: number): { step: number; micro: number; gate: number; clamped: boolean } {
  const at = Math.round(p.start * MICROS);
  const wrapped = mod(at, length * MICROS);
  const raw = Math.round(p.end * MICROS) - at;
  const gate = Math.min(MAX_GATE, Math.max(1, raw));
  return { step: Math.floor(wrapped / MICROS), micro: wrapped % MICROS, gate, clamped: raw > MAX_GATE };
}

/**
 * The steps a take passed over (0-based, wrapped), from `from` to `to` in steps, unwrapped: those
 * whose start it passed (a note there rounds into the step). A step the take began partway through
 * is not counted, so replace keeps the notes it has before that point.
 */
export function coveredSteps(from: number, to: number, length: number): Set<number> {
  const out = new Set<number>();
  const first = Math.round(from * MICROS), last = Math.round(to * MICROS); // sixths [first, last)
  for (let s = Math.ceil(first / MICROS); s * MICROS < last && out.size < length; s++) out.add(mod(s, length));
  return out;
}

export interface TakeInput {
  /** Steps in the pattern, from its first step to its last (1–32). */
  length: number;
  /** The pattern's notes now, one list per step from its first step (`length` lists). */
  existing: readonly (readonly StepNote[])[];
  /** Played notes, positions in steps from the pattern's first step (unwrapped across loops). */
  notes: readonly Played[];
  /** Subtracted from each played pitch: the project's scale root (stored notes sound at stored + root). */
  root?: number;
  /** replace: the steps the take passed over (`span`) lose their notes first. overdub: notes are added. */
  mode: RecordMode;
  /** Where the take started and stopped, in steps (unwrapped). */
  span: { from: number; to: number };
}

export interface Overflow { step: number; note: number }

export interface TakeResult {
  /** Every step of the pattern, from its first step, after the take. */
  steps: StepNote[][];
  /** Steps (0-based from the first step) whose notes changed. */
  changed: number[];
  /** Notes written. */
  written: number;
  /** Notes that did not fit: a step holds 6. The pattern keeps the notes it had, then the earliest played. */
  overflow: Overflow[];
  /** Notes held longer than 16 steps, written with the longest gate (96 sixths). */
  clamped: number;
  /** Notes left out because their pitch less the root is outside 0–127. */
  outOfRange: number;
}

const same = (a: readonly StepNote[], b: readonly StepNote[]): boolean =>
  a.length === b.length && a.every((n, i) => n.note === b[i]!.note && n.velocity === b[i]!.velocity && n.gate === b[i]!.gate && n.micro === b[i]!.micro);

/**
 * Writes a take's notes into a pattern. A note played again on a step that has that pitch replaces
 * it (the later one wins, also within a take); others are added while the step has room.
 */
export function mergeTake(t: TakeInput): TakeResult {
  if (!Number.isInteger(t.length) || t.length < 1 || t.length > PATTERN_STEPS) throw new RangeError(`a pattern is 1–${PATTERN_STEPS} steps, got ${t.length}`);
  const cleared = t.mode === "replace" ? coveredSteps(t.span.from, t.span.to, t.length) : new Set<number>();
  const steps = Array.from({ length: t.length }, (_, s) => (cleared.has(s) ? [] : (t.existing[s] ?? []).map((n) => ({ ...n }))));
  const overflow: Overflow[] = [];
  let written = 0, clamped = 0, outOfRange = 0;
  const root = t.root ?? 0;
  for (const p of [...t.notes].sort((a, b) => a.start - b.start)) {
    const note = p.pitch - root;
    if (note < 0 || note > 127) { outOfRange++; continue; }
    const q = quantise(p, t.length);
    const step = steps[q.step]!;
    const n: StepNote = { note, velocity: Math.max(1, p.velocity & 127), gate: q.gate, micro: q.micro };
    const at = step.findIndex((u) => u.note === note);
    if (at >= 0) step[at] = n;
    else if (step.length < STEP_NOTES) step.push(n);
    else { overflow.push({ step: q.step, note }); continue; }
    written++;
    if (q.clamped) clamped++;
  }
  const changed = steps.flatMap((s, i) => (same(s, t.existing[i] ?? []) ? [] : [i]));
  return { steps, changed, written, overflow, clamped, outOfRange };
}

export interface LaneTakeInput {
  /** Steps in the pattern, and its first step (0-based): lane points are kept by absolute step. */
  length: number;
  firstStep: number;
  /** The pattern's lanes now: 192 points each (null = no value), indexed by lane. */
  existing: readonly (readonly (number | null)[] | undefined)[];
  ccs: readonly PlayedCc[];
  mode: RecordMode;
  span: { from: number; to: number };
}

/**
 * Writes a take's knob moves into the lanes they map to, each at the sixth of the step it was made
 * in (the last move in a sixth wins). Replace empties the part of a moved lane the take passed over
 * first; lanes no knob moved are not touched. Returns only the lanes that changed, whole.
 */
export function mergeLanes(t: LaneTakeInput): { lane: number; points: (number | null)[] }[] {
  const lanes = new Map<number, (number | null)[]>();
  const pointsOf = (lane: number): (number | null)[] => {
    let cur = lanes.get(lane);
    if (!cur) {
      const was = t.existing[lane];
      cur = Array.from({ length: LANE_POINTS }, (_, k) => was?.[k] ?? null);
      if (t.mode === "replace") for (const s of coveredSteps(t.span.from, t.span.to, t.length)) for (let u = 0; u < MICROS; u++) cur[(t.firstStep + s) * MICROS + u] = null;
      lanes.set(lane, cur);
    }
    return cur;
  };
  for (const c of [...t.ccs].sort((a, b) => a.at - b.at)) {
    const k = t.firstStep * MICROS + mod(Math.round(c.at * MICROS), t.length * MICROS);
    if (k >= LANE_POINTS) continue;
    pointsOf(c.lane)[k] = c.value & 127;
  }
  return [...lanes].flatMap(([lane, points]) => {
    const was = t.existing[lane];
    return points.some((v, k) => v !== (was?.[k] ?? null)) ? [{ lane, points }] : [];
  }).sort((a, b) => a.lane - b.lane);
}

/**
 * What was played while not recording: the last `maxEvents` MIDI messages, none older than
 * `maxAgeMs`. Times are the caller's clock (ms).
 */
export class InputBuffer {
  private list: MidiIn[] = [];
  readonly maxEvents: number;
  readonly maxAgeMs: number;
  constructor(maxEvents = 4096, maxAgeMs = 120_000) { this.maxEvents = maxEvents; this.maxAgeMs = maxAgeMs; }
  push(e: MidiIn): void {
    this.list.push({ at: e.at, bytes: [...e.bytes] });
    if (this.list.length > this.maxEvents) this.list.splice(0, this.list.length - this.maxEvents);
  }
  /** The messages kept at `now`, oldest first. */
  events(now: number): MidiIn[] {
    const from = now - this.maxAgeMs;
    if (this.list.length && this.list[0]!.at < from) this.list = this.list.filter((e) => e.at >= from);
    return [...this.list];
  }
  get size(): number { return this.list.length; }
  clear(): void { this.list = []; }
}

export interface CaptureOptions {
  /** Now, in the buffer's clock (ms): notes still held end here. */
  now: number;
  /** One step (a 16th note at the project's tempo), ms. */
  stepMs: number;
  /** The most it keeps, in bars of 16 steps. Default 2 (32 steps, a pattern's most). */
  bars?: number;
  /** A silence this long (steps) between notes starts a new phrase; only the last is kept. Default 16. */
  gapSteps?: number;
  /**
   * A time (ms) the bar grid passes through, when the transport is playing: the pattern then starts
   * on the bar line before the first note. Without it, the first note starts the pattern.
   */
  barOrigin?: number;
}

export interface Captured {
  /** Steps: 16 when what was played fits one bar (or its second bar repeats the first), else 32. */
  length: 16 | 32;
  /** Notes, positions in steps from the pattern's first step. */
  notes: Played[];
  /** Knob moves of track `t` (when asked for), positions in steps. */
  ccs: PlayedCc[];
}

/** Notes as (sixth, pitch) keys, to compare bars. */
const keys = (ns: readonly Played[], from: number): string[] => ns.map((n) => `${Math.round((n.start - from) * MICROS)}:${n.pitch}`).sort();

/**
 * Turns the last phrase in the buffer into a pattern (Ableton Move's Capture): the last `bars` bars
 * before the last note, back to the last silence of `gapSteps`. The length is inferred: 16 steps when
 * the phrase fits a bar or plays the same bar twice (the second is kept), else 32. Null when nothing
 * was played.
 */
export function capture(events: readonly MidiIn[], opts: CaptureOptions, t?: number): Captured | null {
  const bars = opts.bars ?? 2, gap = (opts.gapSteps ?? 16) * opts.stepMs, maxSteps = Math.min(PATTERN_STEPS, bars * 16);
  const all = playedNotes(events, opts.now);
  if (!all.length) return null;
  // The last phrase: back from the last note to a silence of `gap`, and no further than fits the
  // pattern (a note that would round onto the step after its end is left out).
  const last = all[all.length - 1]!.start;
  const fits = (from: number): boolean => Math.round(((last - from) / opts.stepMs) * MICROS) < maxSteps * MICROS;
  const endedBy: number[] = [];
  all.reduce((m, n, i) => (endedBy[i] = Math.max(m, n.end)), -Infinity);
  let firstIdx = all.length - 1;
  for (let i = all.length - 2; i >= 0; i--) {
    if (all[i + 1]!.start - endedBy[i]! >= gap || !fits(all[i]!.start)) break;
    firstIdx = i;
  }
  const first = all[firstIdx]!.start;
  let anchor = first;
  if (opts.barOrigin !== undefined) {
    const bar = 16 * opts.stepMs;
    anchor = opts.barOrigin + Math.floor((first - opts.barOrigin) / bar + 1 / (2 * MICROS * 16)) * bar;
    // Bar lines can push the phrase past the pattern's end: then start a bar later.
    while (!fits(anchor)) anchor += bar;
  }
  const toSteps = (ms: number): number => (ms - anchor) / opts.stepMs;
  let notes = all.slice(firstIdx).filter((n) => Math.round(toSteps(n.start) * MICROS) >= 0)
    .map((n) => ({ ...n, start: Math.max(0, toSteps(n.start)), end: toSteps(n.end) }));
  const lastStep = Math.max(...notes.map((n) => Math.round(n.start * MICROS) / MICROS));
  let length: 16 | 32 = lastStep < 16 && maxSteps >= 16 ? 16 : 32;
  let from = 0;
  if (length === 32) {
    const one = notes.filter((n) => Math.round(n.start * MICROS) < 16 * MICROS), two = notes.filter((n) => Math.round(n.start * MICROS) >= 16 * MICROS);
    if (one.length && keys(one, 0).join() === keys(two, 16).join()) { length = 16; from = 16; notes = two; }
  }
  notes = notes.map((n) => ({ ...n, start: n.start - from, end: n.end - from }));
  const ccs = t === undefined ? [] : playedCcs(events.filter((e) => e.at >= anchor + from * opts.stepMs && e.at <= opts.now), t)
    .map((c) => ({ ...c, at: toSteps(c.at) - from }))
    .filter((c) => c.at >= -0.5 / MICROS && c.at < length);
  return { length, notes, ccs };
}
