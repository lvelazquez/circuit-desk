// The modulators of one track: the LFO and the 8-source matrix.
// Behaviour from circuit-hacks-rc (MIT, (c) 2026 Ghillermo): tools/vcf21_dsp.py, lfosync.py, modmx.py.
import { OWN_PARAMS } from "@circuit-desk/patch";
import type { OwnPatch } from "@circuit-desk/patch";
import {
  ENV2_ATTACK_MS, LFO_DIVS, MATRIX_PARAM_DEFAULTS, STEP_RANDOM_STEPS, clamp, decayMs, isSignedSend, lcgNext, lcgValue,
  lfo2FreeHz, lfoFreeHz, lfoSyncTicks, matrixAmount,
} from "./params.ts";

/**
 * The engine LFO, -1..1. `p` is the device's signed phase: -1 at the start of a cycle. Shapes by
 * stored index (vcf21_dsp.py:926-964): reverse saw, saw, triangle, square, sine, S&H, slewed S&H.
 */
export class Lfo {
  private phase = 0;
  private seed = 0x1234;
  private value = 0;
  private previous = 0;

  reset(): void {
    this.phase = 0;
    this.seed = 0x1234;
    this.previous = 0;
    this.value = lcgValue(lcgNext(this.seed));
  }

  /** Advances `n` samples ending at absolute frame `frame + n`; the synced side follows the transport (lfosync.py). */
  next(frame: number, n: number, rate: number, shape: number, bpm: number, sampleRate: number): number {
    let ph: number;
    if (rate < 0) {
      const ticks = (frame / sampleRate) * (bpm / 60) * 24;
      const c = ticks / lfoSyncTicks(rate);
      ph = c - Math.floor(c);
    } else {
      ph = this.phase + (lfoFreeHz(rate) * n) / sampleRate;
      ph -= Math.floor(ph);
    }
    if (ph < this.phase) {
      this.previous = this.value;
      this.seed = lcgNext(this.seed);
      this.value = lcgValue(this.seed);
    }
    this.phase = ph;
    const p = 2 * ph - 1;
    switch (shape) {
      case 1: return p;
      case 2: return 2 * Math.abs(p) - 1;
      case 3: return p >= 0 ? 1 : -1;
      case 4: return Math.sin(Math.PI * p);
      case 5: return this.value;
      case 6: return this.previous + (this.value - this.previous) * ph;
      default: return -p;
    }
  }
}

/** Matrix sources in knob order. */
const VEL = 0, NOTE = 1, RANDOM = 2, LFO2 = 3, ENV2 = 4, DRUM = 5, POSITION = 6, STEP = 7;

/** The knob range of a code on this engine (modmx.py:145-153; code 25 on the sample engine is -1..63, modmx.py:22). */
export function codeRange(code: number, engine: OwnPatch["engine"]): [number, number] {
  const q = OWN_PARAMS[code - 1]!;
  if (engine === "granular" && q.granular) return [q.granular.min, q.granular.max];
  if (engine === "sample" && code === 25) return [-1, 63];
  if (isSignedSend(code)) return [-64, 63];
  return [q.min, q.max];
}

/**
 * The 8 sources, each -127..127 or 0..127, added to their destination codes (modmx.py:5-29, c_mxoff).
 * The device has no clock of the pattern here, so position and step random assume 16 steps of a
 * sixteenth from frame 0 (estimate).
 */
export class Matrix {
  readonly sources = new Float64Array(8);
  private readonly dest: number[] = [];
  private readonly amount: number[] = [];
  private readonly span: number[] = [];
  private readonly params: readonly number[];
  readonly active: boolean;
  private seed = 0x5a5a5a;
  private noteFrame = -1;
  private drumFrame = -1;
  private lfoPhase = 0;
  private held = 0;
  private slew = 0;
  private stepIndex = -1;

  constructor(patch: OwnPatch) {
    const m = patch.matrix;
    const ok = m.state === "ok";
    this.params = ok && m.params.length === 4 ? m.params : MATRIX_PARAM_DEFAULTS;
    for (const slot of m.slots) {
      const c = ok ? slot.destination : null;
      this.dest.push(c ?? 0);
      this.amount.push(c === null ? 0 : matrixAmount(slot.amountStep));
      if (c === null) this.span.push(0);
      else {
        const [lo, hi] = codeRange(c, patch.engine);
        this.span.push(Math.min(255, hi - lo));
      }
    }
    this.active = this.amount.some((a) => a > 0);
  }

  private random(): number {
    this.seed = lcgNext(this.seed);
    return Math.round(lcgValue(this.seed) * 127);
  }

  noteOn(frame: number, note: number, velocity: number): void {
    this.sources[VEL] = velocity & 127;
    this.sources[NOTE] = clamp((note - 60) * 2, -127, 127);
    this.sources[RANDOM] = this.random();
    this.noteFrame = frame;
  }

  drumHit(frame: number, drum: number): void {
    if (drum === (this.params[2]! >> 5)) this.drumFrame = frame;
  }

  update(frame: number, n: number, bpm: number, sampleRate: number): void {
    if (!this.active) return;
    const s = this.sources;
    const sixteenth = (frame / sampleRate) * (bpm / 60) * 4;

    const p0 = this.params[0]!, zone = p0 >> 5, r = p0 & 31;
    let ph: number;
    if (r < 16) {
      const c = (sixteenth * 6) / LFO_DIVS[15 - r]!;
      ph = c - Math.floor(c);
    } else {
      ph = this.lfoPhase + (lfo2FreeHz(r - 16) * n) / sampleRate;
      ph -= Math.floor(ph);
    }
    if (ph < this.lfoPhase) {
      this.slew = this.held;
      this.held = this.random();
    }
    this.lfoPhase = ph;
    // Shapes: triangle, saw, square, sample & hold, slewed sample & hold (modmx.py use_v2).
    s[LFO2] = zone === 0 ? 127 * (ph < 0.5 ? 4 * ph - 1 : 3 - 4 * ph)
      : zone === 1 ? 127 * (2 * ph - 1)
      : zone === 2 ? (ph < 0.5 ? 127 : -127)
      : zone === 4 ? this.slew + (this.held - this.slew) * ph
      : this.held;

    const p1 = this.params[1]!;
    if (this.noteFrame >= 0) {
      const t = ((frame - this.noteFrame) * 1000) / sampleRate, a = ENV2_ATTACK_MS[(p1 >> 5) & 3]!, d = decayMs(p1);
      s[ENV2] = t < a ? (127 * t) / a : Math.max(0, 127 * (1 - (t - a) / d));
    }
    s[DRUM] = this.drumFrame >= 0 ? Math.max(0, 127 * (1 - ((frame - this.drumFrame) * 1000) / sampleRate / decayMs(this.params[2]!))) : 0;

    const step = Math.floor(sixteenth);
    s[POSITION] = ((step % 16) * 127) / 15;
    const every = STEP_RANDOM_STEPS[(5 * this.params[3]!) >> 7] ?? 1;
    const index = Math.floor(step / every);
    if (index !== this.stepIndex) {
      this.stepIndex = index;
      s[STEP] = this.random();
    }
  }

  /** Adds every slot's offset to `codes` (index code - 1). Clamping is the caller's. */
  apply(codes: Float64Array): void {
    if (!this.active) return;
    for (let k = 0; k < this.dest.length; k++) {
      const c = this.dest[k]!, a = this.amount[k]!;
      if (a === 0) continue;
      codes[c - 1]! += Math.floor((a * Math.round(this.sources[k]!) * this.span[k]!) / 2048);
    }
  }
}
