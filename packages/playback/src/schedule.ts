// Turns an arrangement into timed MIDI messages and hands them out a little ahead of time, so a
// MIDI output with timestamps (Web MIDI) plays them exactly. Pure: no timers, no MIDI access.
// The caller calls `pump(now)` every few milliseconds and sends what it returns.
import { realise, type Arrangement, type AutoTarget } from "@circuit-desk/export";

export interface TimedMessage {
  /** When to send, in the caller's clock (ms). */
  at: number;
  bytes: number[];
  /** The Circuit track (0–7) the message belongs to, for the built-in preview engine. */
  track?: number;
  /** Drums: the pack sample a hit flips to. */
  sample?: number;
  /**
   * An automation change, for the built-in preview. `bytes` then holds the CC that carries it to a
   * Circuit, or is empty where no CC exists (MIDI outputs skip empty messages).
   */
  auto?: { target: AutoTarget; index?: number; value: number };
}

interface Ev { tick: number; order: number; bytes: number[]; track?: number; sample?: number; auto?: TimedMessage["auto"] }

export interface ScheduleOptions {
  /** Send MIDI clock (24 a quarter note) with start and stop. Default false. */
  clock?: boolean;
  /** Loop the arrangement. Default true. */
  loop?: boolean;
  /** How far ahead messages are handed out, ms. Default 100. */
  lookahead?: number;
  /** Tracks (by index 0–7) that do not play. */
  muted?: ReadonlySet<number>;
  /**
   * Random source for step probability and random-direction patterns, rolled again on each pass
   * (0 ≤ x < 1). Default Math.random.
   */
  rng?: () => number;
}

/**
 * All of one pass's messages in tick order; note-offs before note-ons at the same tick. Step
 * probability and random directions are rolled with `opts.rng`. `pass` counts the earlier passes
 * since Play, which CIRCUIT-HACKS step frequency needs.
 */
export function events(a: Arrangement, opts: ScheduleOptions = {}, pass = 0): Ev[] {
  const out: Ev[] = [];
  realise(a, opts.rng ?? Math.random, pass).forEach((t, i) => {
    const channel = a.tracks[i]?.channel ?? 0;
    if (opts.muted?.has(i)) return;
    for (const c of t.ccs) out.push({ tick: c.tick, order: 1, bytes: [0xb0 | (channel & 15), c.cc, c.value], track: i });
    // Automation goes before notes at the same tick, so a hit or note starts with its new value.
    for (const e of t.auto ?? []) {
      out.push({
        tick: e.tick, order: 1, bytes: e.cc ? [0xb0 | (e.cc.channel & 15), e.cc.cc & 127, e.value & 127] : [], track: i,
        auto: { target: e.target, ...(e.index !== undefined ? { index: e.index } : {}), value: e.value },
      });
    }
    for (const n of t.notes) {
      out.push({ tick: n.tick, order: 2, bytes: [0x90 | (channel & 15), n.pitch, n.velocity], track: i, ...(n.sample !== undefined ? { sample: n.sample } : {}) });
      out.push({ tick: n.tick + n.dur, order: 1, bytes: [0x80 | (channel & 15), n.pitch, 0], track: i });
    }
  });
  if (opts.clock) for (let k = 0; k < a.length; k += a.ppq / 24) out.push({ tick: k, order: 0, bytes: [0xf8] });
  return out.sort((x, y) => x.tick - y.tick || x.order - y.order);
}

export class Schedule {
  private evs: Ev[];
  private readonly a: Arrangement;
  private readonly opts: Required<Omit<ScheduleOptions, "muted">> & { muted: ReadonlySet<number> };
  /** Whether a pass can differ from the last (probability, random direction, CIRCUIT-HACKS mods): then each pass is rolled again. */
  private readonly rolls: boolean;
  private readonly msPerTick: number;
  private start = 0;
  /** Index of the next event, and the loop pass it belongs to. */
  private next = 0;
  private pass = 0;
  /** The pass `evs` was made for. */
  private evsPass = 0;
  /** CIRCUIT-HACKS mods, whose step frequency depends on which pass this is. */
  private readonly counts: boolean;
  private sounding = new Map<string, number[]>();
  private running = false;

  constructor(a: Arrangement, opts: ScheduleOptions = {}) {
    if (!(a.bpm > 0) || a.length <= 0) throw new RangeError("nothing to play: the arrangement has no tempo or no length");
    this.a = a;
    this.opts = { clock: opts.clock ?? false, loop: opts.loop ?? true, lookahead: opts.lookahead ?? 100, muted: opts.muted ?? new Set(), rng: opts.rng ?? Math.random };
    this.counts = a.tracks.some((t) => t.arps !== undefined || t.notes.some((n) => n.fx));
    this.rolls = this.counts || a.tracks.some((t) => t.random || t.notes.some((n) => n.prob !== undefined));
    this.evs = events(a, this.opts);
    this.msPerTick = 60_000 / a.bpm / a.ppq;
  }

  get isRunning(): boolean { return this.running; }
  get lengthMs(): number { return this.a.length * this.msPerTick; }

  /** Starts at `now`, from `fromTick` (default the beginning). */
  play(now: number, fromTick = 0): TimedMessage[] {
    this.running = true;
    this.start = now - fromTick * this.msPerTick;
    this.pass = 0;
    if (this.counts && this.evsPass !== 0) { this.evs = events(this.a, this.opts); this.evsPass = 0; }
    this.next = this.evs.findIndex((e) => e.tick >= fromTick);
    if (this.next < 0) this.next = this.evs.length;
    return this.opts.clock ? [{ at: now, bytes: fromTick === 0 ? [0xfa] : [0xfb] }] : [];
  }

  /** The playback position at `now`, in ticks from the start of the arrangement (looped). */
  position(now: number): number {
    if (!this.running) return 0;
    const t = (now - this.start) / this.msPerTick;
    return this.opts.loop ? ((t % this.a.length) + this.a.length) % this.a.length : Math.min(t, this.a.length);
  }

  /** Messages due before `now + lookahead`. Empty when stopped or finished. */
  pump(now: number): TimedMessage[] {
    const out: TimedMessage[] = [];
    const horizon = now + this.opts.lookahead;
    while (this.running) {
      if (this.next >= this.evs.length) {
        if (!this.opts.loop) { this.running = false; break; }
        this.pass++; this.next = 0;
        if (this.rolls) { this.evs = events(this.a, this.opts, this.pass); this.evsPass = this.pass; }
        if (!this.evs.length) break;
      }
      const e = this.evs[this.next]!;
      const at = this.start + (this.pass * this.a.length + e.tick) * this.msPerTick;
      if (at >= horizon) break;
      this.next++;
      out.push({ at: Math.max(at, now), bytes: e.bytes, ...(e.track !== undefined ? { track: e.track } : {}), ...(e.sample !== undefined ? { sample: e.sample } : {}), ...(e.auto ? { auto: e.auto } : {}) });
      this.track(e.bytes);
    }
    return out;
  }

  /**
   * Stops: note-offs for every sounding note, then All Notes Off (CC 123) on each channel used, and
   * clock stop. With `handoff`, only the note-offs: another schedule carries on from here.
   */
  stop(now: number, handoff = false): TimedMessage[] {
    const out: TimedMessage[] = [];
    for (const bytes of this.sounding.values()) out.push({ at: now, bytes: [0x80 | ((bytes[0] ?? 0) & 15), bytes[1] ?? 0, 0] });
    this.sounding.clear();
    if (handoff) { this.running = false; return out; }
    const channels = new Set(this.a.tracks.filter((t, i) => t.notes.length && !this.opts.muted.has(i)).map((t) => t.channel & 15));
    for (const ch of channels) out.push({ at: now, bytes: [0xb0 | ch, 123, 0] });
    if (this.opts.clock && this.running) out.push({ at: now, bytes: [0xfc] });
    this.running = false;
    return out;
  }

  private track(b: number[]): void {
    const kind = (b[0] ?? 0) & 0xf0, key = `${(b[0] ?? 0) & 15}:${b[1]}`;
    if (kind === 0x90) this.sounding.set(key, b);
    else if (kind === 0x80) this.sounding.delete(key);
  }
}

/** Where each track is at `tick`: the pattern (1–8) and step (1–32) playing, or null. */
export function playheads(a: Arrangement, tick: number): ({ pattern: number; step: number } | null)[] {
  return a.tracks.map((t) => {
    const p = t.plays.find((x) => tick >= x.tick && tick < x.tick + x.length);
    if (!p) return null;
    const slot = Math.floor((tick - p.tick) / p.stepTicks);
    return { pattern: p.pattern + 1, step: p.firstStep + (p.order?.[slot] ?? slot) };
  });
}

/**
 * Where track `t` (0–7) is at `tick`, finer than `playheads`: the pattern (1–8) and the position
 * in steps from its first step (fractional), with the pattern's length in steps, first step
 * (1-based) and ticks per step. Null when the track plays nothing there.
 */
export function trackPosition(a: Arrangement, tick: number, t: number): { pattern: number; step: number; length: number; firstStep: number; stepTicks: number } | null {
  const p = a.tracks[t]?.plays.find((x) => tick >= x.tick && tick < x.tick + x.length);
  if (!p) return null;
  let step = (tick - p.tick) / p.stepTicks, length = Math.round(p.length / p.stepTicks);
  if (p.order) {
    // The slot of the play order, as the step of the pattern it sounds.
    const slot = Math.floor(step);
    step = (p.order[slot] ?? 0) + (step - slot);
    length = Math.max(...p.order) + 1;
  }
  return { pattern: p.pattern + 1, step, length, firstStep: p.firstStep, stepTicks: p.stepTicks };
}
