// The oscillator engine of one voice: morph, SHAPE, two oscillators and their interactions, or one
// oscillator with its sub and noise. VA-drum uses the same core (vadrum.ts).
//
// Behaviour from circuit-hacks-rc (MIT, (c) 2026 Ghillermo), re-implemented from tools/vcf21_dsp.py
// (osc_ctrl :1055-1100, waves :1450-1530, two-oscillator loop :1630-1690), oscmod.py and vcf21.py.
// Output is -1..1 at full level; the synth applies the device's half scale.
import type { OwnPatch } from "@circuit-desk/patch";
import { polyBlep } from "../nova/dsp.ts";
import { clamp, lcgNext, lcgValue, noteHz, osc2Ratio, zonePosition, zoneType } from "./params.ts";
import type { NoteStart, Source, SourceContext, SourceFrame, SourceSpec } from "./types.ts";

/** A frame with the paraphonic second note; without it OSC 2 follows `pitch`. */
export interface OscFrame extends SourceFrame {
  pitch2?: number;
}

/** Codes as indexes into SourceFrame.codes. */
const TUNE = 16, FINE = 17, WAVE = 18, SHAPE = 19, LFOP = 20, ENVP = 21, ENVW = 22, LFOW = 23, ENVM = 24, LFOM = 25;
const TUNE2 = 26, FINE2 = 27, WAVE2 = 28, SHAPE2 = 29, MIX = 30, BITSYNC = 31, FM = 32, RING = 33;
/** The supersaw's inner detune at full SHAPE, times the increment (vcf21_dsp.py:159). */
const SS_D1 = 0.0183;

const wrap = (p: number): number => p - Math.floor(p);

/** SHAPE 0..100 as -1..1, with its modulation. */
const shapeOf = (knob: number, mod: number): number => clamp((knob - 50) / 50 + mod, -1, 1);
/** WAVE 0..126 as the morph position 0..1, with its modulation. */
const morphOf = (knob: number, mod: number): number => clamp(knob / 126 + mod, 0, 1);
/** A sub or noise level: stored -64..63 for 0..127, plus depths of -64..63 (oscmod.py:40-52). */
const soloLevel = (stored: number, lfoDepth: number, envDepth: number, lfo: number, env: number): number =>
  clamp((stored + 64) / 128 + (lfoDepth / 64) * lfo + (envDepth / 64) * env, 0, 1);
/** The LFO's and envelope's share of the two-oscillator amounts, from the depth pair starting at `at`. */
const depthMod = (depths: readonly number[] | null, at: number, lfo: number, env: number): number =>
  depths ? (depths[at]! / 64) * lfo + (depths[at + 1]! / 64) * env : 0;

/** Triangle folding: identity inside ±1, reflected outside. */
function fold(x: number): number {
  if (x >= -1 && x <= 1) return x;
  const t = ((x + 1) % 4 + 4) % 4;
  return t < 2 ? t - 1 : 3 - t;
}

/**
 * One oscillator of the pair, as the core drives it: the core owns the phase, the oscillator turns it
 * into a value. The wavetable engine brings its own (wavetable.ts), so that sub, noise, FM, ring and
 * the bit logic are the same code for both, as on the device.
 */
export interface Oscillator {
  phase: number;
  /** Phase step a sample, set by `set`. */
  inc: number;
  seed(offset: number): void;
  /** `m` is the shape -1..1, `q` the morph position 0..1. */
  set(pitch: number, m: number, q: number, sampleRate: number): void;
  wave(p: number, dt: number): number;
}

/** The classic oscillator: its settings for the block and its running phases. */
class Osc implements Oscillator {
  phase = 0;
  readonly side = new Float64Array(6);
  inc = 0;
  private sine = 1;
  private tri = 0;
  private saw = 0;
  private pulse = 0;
  private drive = 1;
  private curve = 0;
  private spread = 0;
  private width = 0.5;

  seed(offset: number): void {
    this.phase = wrap(offset);
    // The six side saws start apart, as free-running phases do on the device.
    for (let k = 0; k < 6; k++) this.side[k] = wrap(offset + (k + 1) * 0.1618034);
  }

  /** `m` is the shape -1..1, `q` the morph position 0..1. */
  set(pitch: number, m: number, q: number, sampleRate: number): void {
    const hz = noteHz(clamp(pitch, 0, 126.99));
    this.inc = hz / sampleRate;
    const q3 = 3 * q, i = Math.min(2, Math.floor(q3)), f = q3 - i;
    this.sine = i === 0 ? 1 - f : 0;
    this.tri = i === 0 ? f : i === 1 ? 1 - f : 0;
    this.saw = i === 1 ? f : i === 2 ? 1 - f : 0;
    this.pulse = i === 2 ? f : 0;
    // Fold drive up to about x8, less on high notes (vcf21_dsp.py:456-465, about 3000 / Hz).
    this.drive = 1 + Math.min(6.88 * Math.max(0, m), 3000 / hz);
    this.curve = Math.max(0, -m);
    this.spread = (m + 1) / 2;
    this.width = (1 + 0.94 * m) / 2;
  }

  /** The morphed value at `p` (0..1); `dt` is the phase step the band-limiting assumes. Advances the side saws. */
  wave(p: number, dt: number): number {
    let y = 0;
    if (this.sine > 0) y += this.sine * fold(this.drive * Math.sin(2 * Math.PI * p));
    if (this.tri > 0) {
      let t = 2 * Math.abs(2 * p - 1) - 1;
      t -= (this.curve / 2) * (1 - t * t);
      y += this.tri * fold(this.drive * t);
    }
    if (this.saw > 0) {
      const s = this.spread;
      let v = (1 - s / 2) * (2 * p - 1 - polyBlep(p, dt));
      if (s > 0) {
        const side = s / 8, d = s * SS_D1;
        for (let k = 0; k < 6; k++) {
          // Pairs at D, 3 D and 6 D above and below.
          const spread = (k < 2 ? 1 : k < 4 ? 3 : 6) * d;
          const inc = this.inc * (k & 1 ? 1 - spread : 1 + spread);
          const ph = wrap(this.side[k]! + inc);
          this.side[k] = ph;
          v += side * (2 * ph - 1 - polyBlep(ph, inc));
        }
      }
      y += this.saw * v;
    }
    if (this.pulse > 0) {
      let v = p < this.width ? 1 : -1;
      v += polyBlep(p, dt) - polyBlep(wrap(p - this.width), dt);
      y += this.pulse * v;
    }
    return y;
  }
}

const to24 = (v: number): number => Math.round(clamp(v, -1, 0.9999999) * 0x800000) & 0xffffff;
const from24 = (v: number): number => ((v << 8) >> 8) / 0x800000;

/** The 24-bit logic of BITSYNC zones 2..6 (xor, or, nor, and, nand) on device-scale words. */
function bitwise(zone: number, a: number, b: number): number {
  const x = to24(a), y = to24(b);
  const r = zone === 2 ? x ^ y : zone === 3 ? x | y : zone === 4 ? ~(x | y) : zone === 5 ? x & y : ~(x & y);
  return from24(r & 0xffffff);
}

export interface OscSetup {
  dual: boolean;
  /** The sub & noise block [LFO>sub, LFO>noise, noise level, env>noise, sub level, env>sub]; null = none. */
  oneOsc: readonly number[] | null;
  /** [LFO>mix, env>mix, LFO>ring, env>ring, LFO>FM, env>FM] (oscmod.py:9). */
  depths: readonly number[] | null;
  /** A patch without the depths block keeps FM as 0..127 = none..full (oscmod.py:13-15). */
  legacyFm: boolean;
}

export function oscSetup(patch: OwnPatch, withSub: boolean): OscSetup {
  const { dual } = patch.flags;
  return {
    dual,
    oneOsc: withSub && !dual && patch.oneOsc.state === "ok" ? patch.oneOsc.values : null,
    depths: patch.oscMod.state === "ok" ? patch.oscMod.depths : null,
    legacyFm: patch.oscMod.state === "absent",
  };
}

/** The old FM amount 0..127 on the centred knob: 64 + k with 508 k^2 <= 3969 v (oscmod.py:15). */
export const legacyFmCode = (v: number): number => 64 + Math.floor(Math.sqrt((3969 * Math.max(0, v)) / 508));

export class OscCore {
  private readonly a: Oscillator;
  private readonly b: Oscillator;
  private subPhase = 0;
  private noiseState = 0x2545f4;
  private lastA = 0;
  private lastPhase = 0;
  private bitSmooth = 0;
  private readonly setup: OscSetup;
  private readonly sampleRate: number;

  constructor(sampleRate: number, setup: OscSetup, make: () => Oscillator = () => new Osc()) {
    this.a = make();
    this.b = make();
    this.sampleRate = sampleRate;
    this.setup = setup;
    this.reset(0);
  }

  /** Forgets the phases; `unison` spreads stacked voices so they do not start as one. */
  reset(unison: number): void {
    this.a.seed(unison * 0.2371);
    this.b.seed(unison * 0.6113);
    this.subPhase = 0;
    this.noiseState = (0x2545f4 + unison * 7919) & 0xffffff;
    this.lastA = this.lastPhase = this.bitSmooth = 0;
  }

  /**
   * Adds `n` samples. `env` moves shape and morph, `pitchEnv` the pitch (VA-drum has its own);
   * `noise` is an extra noise level; the gain ramps from g0 to g1.
   */
  render(
    out: Float32Array, at: number, n: number, f: OscFrame, pitchEnv: number, noise: number, g0: number, g1: number,
  ): void {
    const c = f.codes, { dual, oneOsc, depths } = this.setup, sr = this.sampleRate, env = f.env, lfo = f.lfo;
    const bend = c[TUNE]! + c[FINE]! / 128 + (c[ENVP]! / 64) * pitchEnv * 24 + (c[LFOP]! / 64) * lfo * 6;
    const shapeMod = (c[ENVW]! / 64) * env + (c[LFOW]! / 64) * lfo;
    const morphMod = (c[ENVM]! / 64) * env + (c[LFOM]! / 64) * lfo;
    const A = this.a, B = this.b;
    A.set(f.pitch + bend, shapeOf(c[SHAPE]!, shapeMod), morphOf(c[WAVE]!, morphMod), sr);
    const gStep = (g1 - g0) / n;

    if (!dual) {
      let sub = 0, hiss = noise;
      if (oneOsc) {
        sub = soloLevel(oneOsc[4]!, oneOsc[0]!, oneOsc[5]!, lfo, env);
        hiss += soloLevel(oneOsc[2]!, oneOsc[1]!, oneOsc[3]!, lfo, env);
      }
      const subInc = A.inc / 2;
      for (let i = 0; i < n; i++) {
        A.phase = wrap(A.phase + A.inc);
        let y = A.wave(A.phase, A.inc);
        if (sub > 0) {
          this.subPhase = wrap(this.subPhase + subInc);
          const p = this.subPhase;
          y += sub * ((p < 0.5 ? 1 : -1) + polyBlep(p, subInc) - polyBlep(wrap(p - 0.5), subInc));
        }
        if (hiss > 0) {
          this.noiseState = lcgNext(this.noiseState);
          y += hiss * lcgValue(this.noiseState);
        }
        out[at + i]! += y * (g0 + gStep * (i + 1));
      }
      return;
    }

    const zone = zoneType(c[BITSYNC]!), zonePos = zonePosition(c[BITSYNC]!) / 127;
    const sync = zone === 1;
    // The sync zone's position sweeps OSC 2 up to 31.75 semitones (oscmod: use_osc4).
    const sweep = sync ? zonePosition(c[BITSYNC]!) / 4 : 0;
    const ratio = 12 * Math.log2(osc2Ratio(c[TUNE2]!));
    const pitch2 = (f.pitch2 ?? f.pitch) + ratio + sweep + c[FINE2]! / 128 + (bend - c[TUNE]! - c[FINE]! / 128);
    B.set(pitch2, shapeOf(c[SHAPE2]!, shapeMod), morphOf(c[WAVE2]!, morphMod), sr);

    const mix = clamp(c[MIX]! / 127 + depthMod(depths, 0, lfo, env), 0, 1);
    const ring = clamp(c[RING]! / 127 + depthMod(depths, 2, lfo, env), 0, 1);
    const knob = this.setup.legacyFm ? legacyFmCode(c[FM]!) : c[FM]!;
    const p = clamp((knob - 64) / 64 + depthMod(depths, 4, lfo, env), -1, 1), t = Math.abs(p);
    // Up to half way one direction on a square curve; past it the other fades in, 50 / 50 at the end.
    const main = t <= 0.5 ? 4 * t * t : 1.5 - t, other = t <= 0.5 ? 0 : t - 0.5;
    const intoA = p >= 0 ? main : other, intoB = p >= 0 ? other : main;

    for (let i = 0; i < n; i++) {
      A.phase += A.inc;
      const wrapped = A.phase >= 1;
      A.phase = wrap(A.phase);
      B.phase = sync && wrapped ? wrap((A.phase / A.inc) * B.inc) : wrap(B.phase + B.inc);
      // Phase modulation of up to two cycles each way.
      const o2 = B.wave(intoB > 0 ? wrap(B.phase + 2 * intoB * this.lastA) : B.phase, B.inc);
      let phase = A.phase, dt = A.inc;
      if (intoA > 0) {
        phase = wrap(A.phase + 2 * intoA * o2);
        let step = Math.abs(phase - this.lastPhase);
        if (step > 0.5) step = 1 - step;
        dt = Math.min(step, 3 * A.inc);
      }
      this.lastPhase = phase;
      const o1 = A.wave(phase, dt);
      this.lastA = o1;
      let y = o1 + mix * (o2 - o1);
      if (ring > 0) y += ring * (o1 * o2 - y);
      if (zone >= 2) {
        const base = y / 2;
        this.bitSmooth += (bitwise(zone, o1 / 2, o2 / 2) - base - this.bitSmooth) / 2;
        y = 2 * (base + zonePos * this.bitSmooth);
      }
      if (noise > 0) {
        this.noiseState = lcgNext(this.noiseState);
        y += noise * lcgValue(this.noiseState);
      }
      out[at + i]! += y * (g0 + gStep * (i + 1));
    }
  }
}

export class OscSource implements Source {
  private readonly core: OscCore;
  private started = false;
  readonly finished = false;

  constructor(ctx: SourceContext, make?: () => Oscillator) {
    this.core = new OscCore(ctx.sampleRate, oscSetup(ctx.patch, true), make);
  }

  start(n: NoteStart): void {
    // The oscillators run free: only a voice that was silent gets its starting phases.
    if (this.started) return;
    this.started = true;
    this.core.reset(n.unison);
  }

  release(): void {}

  reset(): void {
    this.started = false;
    this.core.reset(0);
  }

  render(out: Float32Array, at: number, n: number, f: OscFrame): void {
    if (this.started) this.core.render(out, at, n, f, f.env, 0, 1, 1);
  }
}

// VOICES.md "Voices per engine": 4 in poly, 4 in unison, glides.
export const OSC_SOURCE: SourceSpec = {
  polyVoices: 4,
  unisonVoices: 4,
  monoOnly: false,
  ownAmp: false,
  glides: true,
  create: (ctx) => new OscSource(ctx),
};
