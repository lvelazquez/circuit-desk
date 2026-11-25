// The CIRCUIT-HACKS firmware's drum DSP, as numbers: ported from its builder (circuit-hacks-rc,
// MIT, (c) 2026 Ghillermo: tools/drums2_dsp.py, with tools/lfosync.py for the synced LFO). Used by
// the mixer worklet (ring modulator, bitcrush, distortion type, filter, tremolo, attack) and by the
// sampler (pitch envelope, start and cut). Import types only: this runs in the worklet too.
//
// Taken from the builder: tables, ranges, order of the stages and their arithmetic. Estimates: the
// signal level it sees (digital full scale = 1), where a free or synced LFO is when playback
// starts, and the stock distortion's value before this one.
import type { DrumFx } from "@circuit-desk/ncs";

/** The DSP runs at 48 kHz in blocks of 32 frames; its control values move once a block. */
const DSP_RATE = 48_000;
const BLOCK = 32;
/** Synced LFO divisions in 24ths of a quarter note (tools/lfosync.py:31). */
const DIVISIONS = [4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512, 768] as const;
const Q0 = 0.7071, Q1 = 0.05;
const COMB_SIZE = 256;

const clamp1 = (x: number): number => Math.max(-1, Math.min(1, x));

/** Envelope attack and decay time constant, seconds, for the shape -64..63 (drums2_dsp.py:124-129). */
export function envelopeTimes(shape: number): { attack: number; tau: number } {
  return { attack: shape < 0 ? (-shape / 64) * 0.25 : 0, tau: 0.04 * 2 ** (Math.max(0, shape) / 12) };
}

/** The pitch and filter envelope (0..1) `t` seconds after a hit. */
export function envelopeAt(shape: number, t: number): number {
  const { attack, tau } = envelopeTimes(shape);
  if (t < 0) return 0;
  return t < attack ? t / attack : Math.exp(-(t - attack) / tau);
}

/** The pitch envelope's peak in cents: ±24 semitones at ±64 (PE × 96 / 256 semitones). */
export function pitchEnvCents(pitchEnv: number): number { return pitchEnv * 37.5; }

/** The amplitude attack in seconds: (A / 127)², up to 1 s (persist19.py:145). */
export function attackSeconds(attack: number): number { return (attack / 127) ** 2; }

export interface LfoClock {
  bpm: number;
  /** Audio time (s) the transport started at, for synced rates. */
  origin: number;
}

/**
 * The drum LFO's triangle (-1..1) at `time` for a hit at `hit`. A synced rate follows the transport;
 * a free one restarts with the hit, except while it scans the start point (lfo < 0).
 */
export function lfoTriangle(fx: DrumFx, time: number, hit: number, clock: LfoClock): number {
  let phase: number;
  if (fx.lfoSpeed < 0) {
    const period = (DIVISIONS[(-fx.lfoSpeed - 1) >> 2]! / 24) * (60 / clock.bpm);
    const turns = (time - clock.origin) / period;
    phase = -1 + 2 * (turns - Math.floor(turns));
  } else {
    // Hz = 0.1 · 200^(2v / 127); the phase runs -1..1 and starts at 0.5.
    const hz = 0.1 * 200 ** ((2 * fx.lfoSpeed) / 127);
    phase = 0.5 + 2 * hz * (time - (fx.lfo < 0 ? 0 : hit));
  }
  const wrapped = phase - 2 * Math.floor((phase + 1) / 2);
  return 2 * Math.abs(wrapped) - 1;
}

/** The part of the sample a hit plays, as fractions of its length (start point, cut and the LFO's scan). */
export function drumRegion(fx: DrumFx, tri: number): { start: number; end: number } {
  const end = 1 - fx.cut / 128;
  let start = fx.start / 128;
  if (fx.lfo < 0) start = Math.min(start + (-fx.lfo / 128) * (1 - tri), (120 - fx.cut) / 128);
  return { start: Math.max(0, start), end };
}

/** True when the drum needs the per-sample chain (the sampler alone handles pitch envelope and trim). */
export function needsDrumChain(fx: DrumFx): boolean {
  return fx.filter !== "tilt" || fx.ringAmount > 0 || fx.bitcrush > 0 || fx.distortionType !== "stock" || fx.lfo > 0 || fx.attack > 0;
}

/** Filter frequency index 0..63 → hertz, 30 Hz to 7 kHz (drums_dsp.py TF). */
function tableHz(i: number): number { return 30 * (7000 / 30) ** (i / 63); }

/** The distortion types on top of the stock one: drive 1 + 8·d, then soft, hard or folded. */
export function distort(x: number, d: number, type: DrumFx["distortionType"]): number {
  if (type === "stock") return x;
  let u = x * (1 + 8 * d);
  if (type === "hard") return clamp1(u);
  if (type === "soft") { u = clamp1(u); return u + (u - u * u * u) / 2; }
  for (let n = 0; n < 3; n++) {
    if (u > 1) u = 2 - u;
    if (u < -1) u = -2 - u;
  }
  return clamp1(u);
}

type Filter = "none" | "lowpass" | "highpass" | "bandpass" | "notch" | "comb";

/** One drum's chain after the stock tilt EQ and distortion. Mono, like the drum voice. */
export class HacksDrumChain {
  private readonly sr: number;
  readonly fx: DrumFx;
  private readonly clock: LfoClock;
  private readonly block: number;
  private hit: number | null = null;
  private left = 0;
  private filter: Filter = "none";
  private f = 0;
  private q = Q0;
  private low = 0;
  private band = 0;
  private readonly comb = new Float64Array(COMB_SIZE * 4);
  private combAt = 0;
  private combDelay = 6;
  private ringS = 0;
  private ringC = 0.9;
  private crushCount = 0;
  private crushHeld = 0;
  private gain = 1;
  private gainStep = 0;

  constructor(sr: number, fx: DrumFx, clock: LfoClock) {
    this.sr = sr; this.fx = fx; this.clock = clock;
    this.block = Math.max(1, Math.round((BLOCK * sr) / DSP_RATE));
  }

  /** A hit at audio time `time`. */
  trigger(time: number): void {
    this.hit = time;
    this.left = 0;
    this.ringS = 0; this.ringC = 0.9;
    this.crushCount = 0;
    if (this.fx.attack > 0) { this.gain = 0; this.gainStep = 0; }
  }

  /** Playback stopped: forget the hit and the filter's tail. */
  reset(): void {
    this.hit = null; this.left = 0; this.low = 0; this.band = 0; this.comb.fill(0); this.gain = 1; this.gainStep = 0;
  }

  /** The control values for the block starting at `time`; `eq` is the drum's stored EQ knob (the filter frequency). */
  private control(time: number, eq: number): void {
    const fx = this.fx, hit = this.hit ?? time;
    const env = this.hit === null ? 0 : envelopeAt(fx.envShape, time - hit);
    const sweep = Math.floor(fx.envCutoff * env);
    const x = Math.round(eq) - 64;
    const index = (i: number): number => Math.max(0, Math.min(63, i + sweep));
    const svf = (kind: Filter, i: number): void => {
      this.filter = kind;
      this.f = 2 * Math.sin((Math.PI * Math.min(tableHz(index(i)), this.sr / 6)) / this.sr);
      this.q = Q0 - (fx.resonance / 127) * (Q0 - Q1);
    };
    if (fx.filter === "dj") {
      if (x < 0) svf("lowpass", x + 64);
      else if (x > 0) svf("highpass", x);
      else if (fx.envCutoff !== 0) svf("lowpass", 63);
      else this.filter = "none";
    } else if (fx.filter === "bandpass" || fx.filter === "notch") svf(fx.filter, (x + 64) >> 1);
    else if (fx.filter === "comb") {
      const k = Math.max(0, Math.min(127, x + 64 + 2 * sweep));
      this.filter = "comb";
      this.combDelay = Math.max(1, Math.round((Math.max(6, Math.round(255 * (6 / 255) ** (k / 127))) * this.sr) / DSP_RATE));
      this.q = (fx.resonance / 127) * 0.95;
    } else this.filter = "none";

    let target = 1;
    if (fx.lfo > 0) target = 1 - (fx.lfo / 64) * ((lfoTriangle(fx, time, hit, this.clock) + 1) / 2);
    if (fx.attack > 0 && this.hit !== null) target *= Math.min(1, (time - hit) / attackSeconds(fx.attack));
    this.gainStep = (target - this.gain) / this.block;
  }

  /** One sample at audio time `time`; `drive` is the drum's distortion knob 0..1, `eq` its EQ knob 0..127. */
  process(input: number, time: number, drive: number, eq: number): number {
    const fx = this.fx;
    if (this.left <= 0) { this.control(time, eq); this.left = this.block; }
    this.left--;
    let x = input;
    if (fx.ringAmount > 0) {
      const f = 2 * Math.sin((Math.PI * tableHz(fx.ringFreq >> 1)) / this.sr);
      this.ringS += f * this.ringC;
      this.ringC -= f * this.ringS;
      x += (fx.ringAmount / 128) * (x * this.ringC - x);
    }
    if (fx.bitcrush > 0) {
      this.crushCount -= DSP_RATE / this.sr;
      if (this.crushCount <= 0) {
        const steps = 2 ** (15 - Math.floor((12 * fx.bitcrush) / 15));
        this.crushHeld = Math.floor(x * steps) / steps;
        this.crushCount += 1 + Math.floor(fx.bitcrush / 3);
      }
      x = this.crushHeld;
    }
    x = distort(x, drive, fx.distortionType);
    if (this.filter === "comb") {
      const n = this.comb.length;
      const y = (1 - this.q) * x + this.q * this.comb[(this.combAt - this.combDelay + n) % n]!;
      this.comb[this.combAt] = y;
      this.combAt = (this.combAt + 1) % n;
      x = y;
    } else if (this.filter !== "none") {
      this.low = clamp1(this.low + this.f * this.band);
      const high = x / 2 - this.low - 2 * this.q * this.band;
      this.band = clamp1(this.band + this.f * high);
      const out = this.filter === "lowpass" ? this.low : this.filter === "highpass" ? high : this.filter === "bandpass" ? this.band : this.low + high;
      x = clamp1(2 * out);
    }
    this.gain += this.gainStep;
    return x * this.gain;
  }
}
