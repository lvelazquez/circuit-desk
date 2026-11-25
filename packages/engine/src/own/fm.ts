// One voice of CIRCUIT-HACKS' 8-operator FM: the 1 ms control tick (envelopes, scaling, ratios, the
// amplitude limits) and the per-sample operator loop.
//
// A re-implementation of circuit-hacks-rc (MIT License, Copyright (c) 2026 Ghillermo):
//   the tick:    tools/fm8.py:313-371 (reference model) and tools/fm8arm.py:218-390 (what the ARM adds to it)
//   the DSP:     tools/granular_dsp.py:380-430 (c1_idl, the N-operator loop), tools/vcf21_dsp.py:181-258
//   pitch/shape: tools/vcf21_dsp.py:1071-1090 (osc_ctrl); the noise: vcf21_dsp.py:1691-1695
//
// Level: the device's oscillators sit at ±0.5 of full scale; here that is ±1.
import {
  AACAP, AMP0, ATT_MUL, BEXP, E_OFF, EMAX, EXP, FIX, FLOOR, FM_ALGORITHMS, FM_GLB, FM_OPB, FM_OPS, FM_PEG, fmParams, G_ALG, G_FB, G_NZ,
  G_NZOP, G_SYNC, G_TRN, KW_CAR, LS_K, M_FULL, NY, O_BP, O_CRS, O_DET, O_FINE, O_KVS, O_L, O_LD, O_MODE, O_OL, O_R, O_RD, O_RS, PEG_C,
  PEG_K, RS_K, SLOPE, STEP, VEL_K,
} from "./fm-data.ts";
import type { FmAlgorithm } from "./fm-data.ts";
import type { NoteStart, Source, SourceContext, SourceFrame, SourceSpec } from "./types.ts";

const ENVS = FM_OPS + 1; // eight operators and the pitch envelope
const Q23 = 1 / (1 << 23);
const OUT_GAIN = 2;
/** The DSP smooths each AMP by 1/32 a sample at 48 kHz. */
const SMOOTH_48K = 1 / 32;

export interface FmEnvelopes {
  /** Levels x 256. */
  e: Int32Array;
  /** 0..3 the stage, 4 holding at sustain, 5 released and done. */
  st: Uint8Array;
  gate: boolean;
}

export function fmEnvelopes(): FmEnvelopes {
  const e = new Int32Array(ENVS);
  e[FM_OPS] = PEG_C << 8;
  return { e, st: new Uint8Array(ENVS).fill(5), gate: false };
}

/**
 * One control tick of `dt` ms (fm8.py:322-365). Writes each operator's attenuation to `att` (-1 = silent)
 * and returns the pitch factor x 4096 (pitch envelope and transpose).
 */
export function fmTick(P: Uint8Array, v: FmEnvelopes, gate: boolean, note: number, velocity: number, dt: number, isNew: boolean, att: Int32Array): number {
  const { e, st } = v;
  if (isNew) st.fill(0);
  else if (v.gate && !gate) for (let i = 0; i < ENVS; i++) if (st[i] !== 5) st[i] = 3;
  v.gate = gate;
  const rsNote = Math.max(0, note - 24);
  for (let i = 0; i < ENVS; i++) {
    const s = st[i]!;
    if (s >= 4) continue;
    const op = i < FM_OPS;
    const b = op ? FM_OPB * i : FM_PEG;
    const target = (P[b + O_L + s]! * STEP) << 8;
    const rate = P[b + O_R + s]! + (op ? (P[b + O_RS]! * rsNote * RS_K) >> 6 : 0);
    let slope = SLOPE[Math.min(127, rate)]! * dt;
    let level = e[i]!;
    if (target > level) {
      if (op) {
        // The DX7's attack jump, and a rising stage is faster; the pitch envelope has neither.
        if (level < FLOOR << 8) level = FLOOR << 8;
        slope *= ATT_MUL;
      }
      level = Math.min(target, level + slope);
    } else level = Math.max(target, level - slope);
    e[i] = level;
    if (level === target) st[i] = s === 2 ? 4 : s === 3 ? 5 : s + 1;
  }

  for (let k = 0; k < FM_OPS; k++) {
    const b = FM_OPB * k;
    if (P[b + O_OL] === 0 || e[k]! < 256) { att[k] = -1; continue; }
    let a = EMAX - (e[k]! >> 8) + (99 - P[b + O_OL]!) * STEP + ((P[b + O_KVS]! * (127 - velocity) * VEL_K) >> 5);
    // Both sides only attenuate: the engine ignores the DX7's curve types.
    const dist = note - (P[b + O_BP]! + 21);
    if (dist > 0) a += (P[b + O_RD]! * dist * LS_K) >> 4;
    else if (dist < 0) a += (P[b + O_LD]! * -dist * LS_K) >> 4;
    att[k] = a;
  }

  let pu = (((e[FM_OPS]! >> 8) - PEG_C) * PEG_K) >> 12;
  pu += ((P[FM_GLB + G_TRN]! - 24) * 85) >> 2;
  const q = pu >> 8, f = pu & 255;
  const pf = f === 0 ? 4096 : (EXP[256 - f]! * 8192) >> 16;
  return q >= 0 ? pf << q : pf >> -q;
}

/** Linear amplitude (Q23) of an attenuation in units (fm8.py:368-371). */
export function fmAmp(att: number): number {
  if (att < 0) return 0;
  const q = att >> 8;
  return q >= 24 ? 0 : (EXP[att & 255]! * AMP0) >> q;
}

/**
 * Operator k's ratio x 65536 before the pitch factor (fm8.py:374-383). `inc` is the note's phase step at
 * 48 kHz (2^24 a cycle), used by fixed mode only.
 *
 * Upstream's fixed mode comes out at 1/8 of its own "1 Hz base" note: both the model and the ARM code
 * shift right by 3 once more. Kept, since this previews what the device runs.
 */
export function fmRatio(P: Uint8Array, k: number, inc: number): number {
  const b = FM_OPB * k;
  if (P[b + O_MODE]) {
    const c = P[b + O_CRS]! & 3;
    return Math.min(0x7fffff, Math.floor((Math.floor((FIX[P[b + O_FINE]!]! * 8) / Math.max(1, inc)) * 10 ** c) / 8));
  }
  let x = P[b + O_CRS] === 0 ? 2048 : P[b + O_CRS]! * 4096;
  x = Math.floor((x * (100 + P[b + O_FINE]!)) / 100);
  x = Math.floor((x * (4096 + (P[b + O_DET]! - 7) * 4)) / 4096);
  return x * 16;
}

/** SHAPE and its two modulations as the modulators' brightness x 256 (0.26 .. 3.7 times). */
export function fmBrightness(codes: Float64Array, env: number, lfo: number): number {
  const shape = (codes[19]! - 50) / 50 + (codes[22]! / 64) * env + (codes[23]! / 64) * lfo;
  const m = Math.max(-1, Math.min(1, shape));
  return BEXP[Math.max(0, Math.min(63, Math.floor(0.94 * m * 32) + 32))]!;
}

/** The note in semitones with TUNE, FINE, envelope and LFO -> pitch, clamped as the oscillator's. */
export function fmPitch(f: SourceFrame): number {
  const c = f.codes;
  const p = f.pitch + c[16]! + c[17]! / 128 + (c[21]! / 64) * f.env * 24 + (c[20]! / 64) * f.lfo * 6;
  return Math.max(0, Math.min(0x7effff / 65536, p));
}

class FmVoice implements Source {
  finished = true;

  private readonly P: Uint8Array;
  private readonly sampleRate: number;
  private readonly alg: FmAlgorithm;
  private readonly smooth: number;
  private readonly samplesPerTick: number;
  /** The operators computed, top down: a higher modulator is then this sample's, as on the DX7. */
  private readonly order: Int32Array;
  /** Operator k's modulators are sources[from[k] .. from[k + 1]]. */
  private readonly from = new Int32Array(FM_OPS + 1);
  private readonly sources: Int32Array;
  private readonly carrier = new Float64Array(FM_OPS);
  private readonly fbSrc: number;
  private readonly fbDst: number;

  private readonly env = fmEnvelopes();
  private readonly att = new Int32Array(FM_OPS);
  private readonly phase = new Float64Array(FM_OPS);
  private readonly ratio = new Float64Array(FM_OPS);
  private readonly target = new Float64Array(FM_OPS);
  private readonly amp = new Float64Array(FM_OPS);
  private readonly y1 = new Float64Array(FM_OPS);
  private readonly y2 = new Float64Array(FM_OPS);
  private feedback = 0;
  private noiseLevel = 0;
  private noise = 0;
  private note = 60;
  private velocity = 100;
  private gate = false;
  private isNew = false;
  private wait = 0;

  constructor(ctx: SourceContext) {
    const P = (this.P = fmParams(ctx.patch, ctx.fm8));
    this.sampleRate = ctx.sampleRate;
    this.smooth = 1 - (1 - SMOOTH_48K) ** (48000 / ctx.sampleRate);
    this.samplesPerTick = ctx.sampleRate / 1000;
    const alg = (this.alg = FM_ALGORITHMS[P[FM_GLB + G_ALG]!]!);
    this.fbSrc = alg.feedback?.[0] ?? -1;
    this.fbDst = alg.feedback?.[1] ?? -1;
    const order: number[] = [];
    for (let k = alg.n - 1; k >= 0; k--) if ((alg.used >> k) & 1) order.push(k);
    this.order = Int32Array.from(order);
    const sources: number[] = [];
    for (let k = 0; k < FM_OPS; k++) {
      this.from[k] = sources.length;
      // The feedback's matrix entry replaces a plain modulation of the same pair.
      for (const [s, d] of alg.mods) if (d === k && !(d === this.fbDst && s === this.fbSrc)) sources.push(s);
    }
    this.from[FM_OPS] = sources.length;
    this.sources = Int32Array.from(sources);
    const k = Math.floor(KW_CAR / alg.carriers.length) * Q23;
    for (const c of alg.carriers) this.carrier[c] = k;
  }

  start(n: NoteStart): void {
    this.note = n.note;
    this.gate = true;
    // Legato changes the note only: velocity and envelopes stay.
    if (!n.retrigger && !this.finished) return;
    this.velocity = Math.max(0, Math.min(127, n.velocity));
    this.isNew = true;
    this.wait = 0;
    if (this.finished) this.noise = (0x1234 + 7919 * n.unison) & 0xffffff;
    if (this.P[FM_GLB + G_SYNC]) this.phase.fill(0);
    this.finished = false;
  }

  release(): void {
    this.gate = false;
  }

  reset(): void {
    const fresh = fmEnvelopes();
    this.env.e.set(fresh.e);
    this.env.st.set(fresh.st);
    this.env.gate = false;
    this.phase.fill(0);
    this.silence();
    this.gate = false;
    this.isNew = false;
    this.wait = 0;
  }

  private silence(): void {
    this.target.fill(0);
    this.amp.fill(0);
    this.y1.fill(0);
    this.y2.fill(0);
    this.noiseLevel = 0;
    this.finished = true;
  }

  /** The control tick; false when the voice has died away. */
  private tick(cycles: number, inc: number, brightness: number): boolean {
    const P = this.P, alg = this.alg;
    // A note released before its first tick still gets one tick with the gate open.
    const gate = this.isNew || this.gate;
    const pf = fmTick(P, this.env, gate, this.note, this.velocity, 1, this.isNew, this.att);
    this.isNew = false;
    const fb = P[FM_GLB + G_FB]!;
    this.feedback = Math.min(M_FULL, fb * fb * brightness) * Q23;

    for (const k of this.order) {
      const R = Math.min(0x7fffff, Math.floor((fmRatio(P, k, inc) * pf) / 4096));
      this.ratio[k] = R / 65536;
      let a = fmAmp(this.att[k]!);
      const f = Math.floor((cycles * (1 << 24) * R) / 65536);
      if (f >= NY) a = 0;
      else if (this.carrier[k] === 0) {
        a = Math.min(M_FULL, Math.floor((a * brightness) / 256));
        // No aliasing: a modulator's index is capped by the room above its frequency.
        const kf = f >>> 11;
        if (kf) a = Math.min(a, Math.floor((((NY - f) >>> 11) * AACAP) / kf));
      }
      this.target[k] = a * Q23;
    }

    const e = this.env.e;
    const noise = P[FM_GLB + G_NZ]!;
    const noiseOp = P[FM_GLB + G_NZOP]!;
    const ne = e[noiseOp]! >> 8;
    this.noiseLevel = noise && ne ? Math.floor(((fmAmpHalf(EMAX - ne)) * noise * noise * 4) / 512) * Q23 : 0;

    if (gate) return true;
    if (noise && ne >= E_OFF) return true;
    for (const c of alg.carriers) if (P[FM_OPB * c + O_OL] && e[c]! >> 8 >= E_OFF) return true;
    return false;
  }

  render(out: Float32Array, at: number, n: number, f: SourceFrame): void {
    if (this.finished) return;
    const freq = 440 * 2 ** ((fmPitch(f) - 69) / 12);
    const cycles = freq / this.sampleRate;
    const inc = Math.round((freq * (1 << 24)) / 48000);
    const brightness = fmBrightness(f.codes, f.env, f.lfo);
    const { order, from, sources, carrier, phase, ratio, target, amp, y1, y2, smooth, fbSrc, fbDst } = this;

    for (let i = 0; i < n; i++) {
      if (this.wait <= 0) {
        if (!this.tick(cycles, inc, brightness)) { this.silence(); return; }
        this.wait += this.samplesPerTick;
      }
      this.wait -= 1;
      const fb = this.feedback;
      let sum = 0;
      for (let j = 0; j < order.length; j++) {
        const k = order[j]!;
        const a = (amp[k] = amp[k]! + (target[k]! - amp[k]!) * smooth);
        let ph = phase[k]! + cycles * ratio[k]!;
        ph -= Math.floor(ph);
        phase[k] = ph;
        let mod = 0;
        for (let s = from[k]!, end = from[k + 1]!; s < end; s++) mod += y1[sources[s]!]!;
        if (k === fbDst) {
          // Its own output: the mean of the last two, as the DX7. A longer loop: twice that, one sample back.
          mod += fbSrc === fbDst ? fb * (y1[k]! + y2[k]!) : Math.min(1, 2 * fb) * y1[fbSrc]!;
        }
        // u: -1..1 is one cycle; ToInt32 does the DSP's 24-bit wrap.
        const u = (((2 * ph + 4 * mod) * 2147483648) | 0) / 2147483648;
        // The DSP's sine: a parabola, then refined.
        const p = 4 * (u - u * Math.abs(u));
        const y = a * (0.75 * p + 0.25 * p * Math.abs(p));
        y2[k] = y1[k]!;
        y1[k] = y;
        sum += carrier[k]! * y;
      }
      if (this.noiseLevel > 0) {
        this.noise = (this.noise * 0x0343fd + 0x269ec3) % 0x1000000;
        sum += ((this.noise << 8) >> 8) * Q23 * this.noiseLevel;
      }
      out[at + i] = out[at + i]! + sum * OUT_GAIN;
    }
  }
}

/** The noise operator's envelope as 0..32767. */
function fmAmpHalf(att: number): number {
  return (EXP[att & 255]! >> (att >> 8)) >> 1;
}

export const FM_SOURCE: SourceSpec = {
  polyVoices: 6,
  unisonVoices: 6,
  monoOnly: false,
  ownAmp: true,
  glides: true,
  create: (ctx) => new FmVoice(ctx),
};
