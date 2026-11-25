// The wavetable engine of the CIRCUIT-HACKS own synth: the oscillator reading a table of up to 9
// frames, with position, warp and band-limited copies of each frame.
//
// Behaviour from circuit-hacks-rc (MIT, (c) 2026 Ghillermo), re-implemented from:
//   docs/VOICES.md:145-157 (knobs, Nova tables, sample cycles, warp)
//   tools/vcf21_dsp.py:673-693 (18 levels of 1024 points, their harmonics; position and warp maths)
//   tools/vcf21_dsp.py:382-392 (the level is chosen for the warp's steeper side)
//   tools/vcf21_dsp.py:1069-1078 (pitch: note + TUNE + FINE / 128 + env x 24 + LFO x 6 semitones)
//   tools/vcf21.py:379-399 (OSC 2's TUNE is a ratio)
//   tools/granular_dsp.py:794-865 (a sample's single cycle: period by AMDF, resampled, no DC)
//   tools/wtui.py:8-10, :44 (frame ids, the pre-fill table)
//
// Frames: ids below 144 are Nova table t = id / 9 (stock wave 14 + t), frame id % 9, read from
// ctx.assets.wavetables.get(14 + t)[frame]. Without them the frames are STAND-INS generated here
// (additive mathematics, no Novation data). Ids 144 + s take one cycle from pack sample s.
//
// As on the device it is the oscillator engine with other waves: pitch, mix, FM, RING, BITSYNC, the
// sub, the noise and paraphony come from osc.ts.
import { OscSource } from "./osc.ts";
import type { Oscillator } from "./osc.ts";
import { clamp } from "./params.ts";
import type { OwnSample, SourceContext, SourceSpec } from "./types.ts";

export const WT_FRAME_LEN = 1024;
/** Harmonics kept by each level (vcf21_dsp.py:679). */
export const WT_HARMONICS: readonly number[] = [256, 256, 256, 192, 128, 96, 64, 48, 32, 24, 16, 12, 8, 6, 4, 3, 2, 1];
/** Levels 0 and 1 are copies of level 2, and the device never picks below 2. */
const FIRST_LEVEL = 2;
/** One guard point per level, so interpolation needs no wrap. */
const STRIDE = WT_FRAME_LEN + 1;
const NOVA_FIRST_WAVE = 14;
const SAMPLE_FRAME_ID = 144;
/** The table a patch without frames is filled with (wtui.py:44). */
const DEFAULT_TABLE = 6;

const SINE = Float64Array.from({ length: WT_FRAME_LEN }, (_, i) => Math.sin((2 * Math.PI * i) / WT_FRAME_LEN));

/** One single cycle (any length) to the 18 levels, DC removed. Levels are stored from FIRST_LEVEL up. */
export function bandLimitFrame(cycle: ArrayLike<number>): Float32Array {
  const n = cycle.length;
  const out = new Float32Array((WT_HARMONICS.length - FIRST_LEVEL) * STRIDE);
  if (n < 2) return out;
  const top = Math.min(WT_HARMONICS[FIRST_LEVEL]!, Math.floor(n / 2));
  const re = new Float64Array(top + 1), im = new Float64Array(top + 1);
  for (let k = 1; k <= top; k++) {
    let a = 0, b = 0;
    for (let j = 0; j < n; j++) {
      const w = (2 * Math.PI * ((k * j) % n)) / n;
      a += cycle[j]! * Math.cos(w);
      b += cycle[j]! * Math.sin(w);
    }
    const scale = 2 * k === n ? 1 / n : 2 / n; // the Nyquist bin has no mirror
    re[k] = a * scale;
    im[k] = b * scale;
  }
  // Add harmonics from the narrowest level outwards, copying the sum at each level's cap.
  const sum = new Float64Array(WT_FRAME_LEN);
  let k = 1;
  for (let level = WT_HARMONICS.length - 1; level >= FIRST_LEVEL; level--) {
    for (; k <= Math.min(WT_HARMONICS[level]!, top); k++) {
      for (let j = 0; j < WT_FRAME_LEN; j++) {
        const at = (k * j) % WT_FRAME_LEN;
        sum[j]! += re[k]! * SINE[(at + WT_FRAME_LEN / 4) % WT_FRAME_LEN]! + im[k]! * SINE[at]!;
      }
    }
    const base = (level - FIRST_LEVEL) * STRIDE;
    for (let j = 0; j < WT_FRAME_LEN; j++) out[base + j] = sum[j]!;
    out[base + WT_FRAME_LEN] = sum[0]!;
  }
  return out;
}

/** A stand-in for Nova frame `frame` of table `table`: brighter with the frame, coloured by the table. */
export function standInCycle(table: number, frame: number): Float32Array {
  const n = 256;
  const out = new Float32Array(n);
  const harmonics = 1 + frame * (4 + (table % 4));
  const evenLevel = (table % 3) / 2;
  const tilt = 1 + (table % 5) * 0.12;
  const comb = 2 + (table % 7);
  let peak = 0;
  for (let j = 0; j < n; j++) {
    let v = 0;
    for (let k = 1; k <= harmonics; k++) {
      const level = (k % 2 === 0 ? evenLevel : 1) * (k % comb === comb - 1 ? 0.35 : 1);
      v += (level / k ** tilt) * Math.sin((2 * Math.PI * k * j) / n);
    }
    out[j] = v;
    peak = Math.max(peak, Math.abs(v));
  }
  for (let j = 0; j < n; j++) out[j]! /= peak || 1;
  return out;
}

/** One period of a pack sample (granular_dsp.py:794-837), normalised to a peak of 1. */
export function sampleCycle(sample: OwnSample | undefined): Float32Array {
  const out = new Float32Array(WT_FRAME_LEN);
  const data = sample?.channels[0];
  if (!data || data.length < 2) return out;
  let from = 0;
  let period = Math.min(WT_FRAME_LEN, data.length); // a short sample is itself one cycle
  if (data.length >= 2048) {
    from = data.length >> 2;
    const diff = new Float64Array(WT_FRAME_LEN);
    let min = Infinity;
    for (let lag = 16; lag < WT_FRAME_LEN; lag++) {
      let d = 0;
      for (let i = 0; i < 512; i++) d += Math.abs((data[from + i] ?? 0) - (data[from + lag + i] ?? 0));
      diff[lag] = d;
      min = Math.min(min, d);
    }
    // The first lag within 1/8 of the smallest, then down its slope.
    const limit = min * 1.125 + 1e-3;
    let lag = 16;
    while (lag < WT_FRAME_LEN - 1 && diff[lag]! > limit) lag++;
    while (lag < WT_FRAME_LEN - 1 && diff[lag + 1]! < diff[lag]!) lag++;
    period = lag;
  }
  let mean = 0;
  for (let i = 0; i < WT_FRAME_LEN; i++) {
    const p = from + (i * period) / WT_FRAME_LEN;
    const k = Math.floor(p);
    const a = data[k] ?? 0, b = data[k + 1] ?? a;
    out[i] = a + (b - a) * (p - k);
    mean += out[i]!;
  }
  mean /= WT_FRAME_LEN;
  let peak = 0;
  for (let i = 0; i < WT_FRAME_LEN; i++) {
    out[i]! -= mean;
    peak = Math.max(peak, Math.abs(out[i]!));
  }
  if (peak > 1e-6) for (let i = 0; i < WT_FRAME_LEN; i++) out[i]! /= peak;
  return out;
}

// Building levels costs a few milliseconds a frame, so voices share them per source array.
const fromData = new WeakMap<object, Float32Array>();
const standIns = new Map<number, Float32Array>();

function cached<K extends object>(key: K, make: () => ArrayLike<number>): Float32Array {
  let f = fromData.get(key);
  if (!f) {
    f = bandLimitFrame(make());
    fromData.set(key, f);
  }
  return f;
}

function loadFrame(id: number, ctx: SourceContext): Float32Array {
  if (id >= SAMPLE_FRAME_ID) {
    const s = ctx.assets.samples?.get((id - SAMPLE_FRAME_ID) & 63);
    return s ? cached(s, () => sampleCycle(s)) : bandLimitFrame([]);
  }
  const table = Math.floor(id / 9), frame = id % 9;
  const given = ctx.assets.wavetables?.get(NOVA_FIRST_WAVE + table)?.[frame];
  if (given) return cached(given, () => given);
  let f = standIns.get(id);
  if (!f) {
    f = bandLimitFrame(standInCycle(table, frame));
    standIns.set(id, f);
  }
  return f;
}

function tableFrames(ctx: SourceContext): Float32Array[] {
  const w = ctx.patch.wavetable;
  const count = w.state === "ok" ? Math.min(9, w.frames) : 0;
  const ids = count > 0 ? w.frameIds.slice(0, count) : Array.from({ length: 9 }, (_, f) => DEFAULT_TABLE * 9 + f);
  return ids.map((id) => loadFrame(id, ctx));
}

/** A wavetable oscillator: the frame pair and band-limit level of the block, and the warp. */
class WtOsc implements Oscillator {
  phase = 0;
  inc = 0;
  private knee = 0.5;
  private a: Float32Array = new Float32Array(0);
  private b: Float32Array = new Float32Array(0);
  private weight = 0;
  private base = 0;
  private readonly frames: readonly Float32Array[];

  constructor(frames: readonly Float32Array[]) {
    this.frames = frames;
  }

  seed(offset: number): void {
    this.phase = offset - Math.floor(offset);
  }

  set(pitch: number, m: number, q: number, sampleRate: number): void {
    this.inc = (440 * 2 ** ((clamp(pitch, 0, 127) - 69) / 12)) / sampleRate;
    // Warp: the phase bends through (knee, 0.5); the shape -1..1 moves the knee 0.95 -> 0.05.
    this.knee = 0.95 - 0.45 * (m + 1);
    const effective = this.inc * Math.max(0.5 / this.knee, 0.5 / (1 - this.knee));
    let level = FIRST_LEVEL;
    while (level < WT_HARMONICS.length - 1 && effective * 2 * WT_HARMONICS[level]! > 1) level++;
    this.base = (level - FIRST_LEVEL) * STRIDE;
    const at = q * (this.frames.length - 1);
    const i = Math.min(this.frames.length - 1, Math.floor(at));
    this.a = this.frames[i]!;
    this.b = this.frames[Math.min(this.frames.length - 1, i + 1)]!;
    this.weight = at - i;
  }

  wave(p: number): number {
    const k = this.knee;
    const bent = p < k ? (p * 0.5) / k : 0.5 + ((p - k) * 0.5) / (1 - k);
    const x = bent * WT_FRAME_LEN;
    const i = Math.min(WT_FRAME_LEN - 1, Math.floor(x));
    const f = x - i, at = this.base + i;
    const a0 = this.a[at]!, b0 = this.b[at]!;
    const a = a0 + (this.a[at + 1]! - a0) * f;
    const b = b0 + (this.b[at + 1]! - b0) * f;
    return a + (b - a) * this.weight;
  }
}

// VOICES.md:263-275: a variant of the oscillator, so 4 in poly, 4 in unison, and it glides.
export const WAVETABLE_SOURCE: SourceSpec = {
  polyVoices: 4,
  unisonVoices: 4,
  monoOnly: false,
  ownAmp: false,
  glides: true,
  create: (ctx) => {
    const frames = tableFrames(ctx);
    return new OscSource(ctx, () => new WtOsc(frames));
  },
};
