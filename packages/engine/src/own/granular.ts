// The granular engine of the CIRCUIT-HACKS own synth: up to 16 grains of one pack sample, mono voice.
//
// Behaviour from circuit-hacks-rc (MIT, (c) 2026 Ghillermo). The numbers below are ported from:
//   tools/granular_dsp.py:272-283  the size, window and gain tables
//   tools/granular_dsp.py:470-580  the voice: zone, scan, size, density, spawning
//   tools/granular_dsp.py:582-680  one grain: pitch, spreads, reverse, stereo side, trapezoid window
//   tools/granular_dsp.py:464-468  the random generator
//   tools/vcf21.py:123, :788-795, :2184-2215  the stretch note mode
//   docs/VOICES.md:125-135, :379-390
//
// Source: code 25 holds a pack sample index (the device writes the drum's current sample into it,
// vcf21.py:758-763), read from ctx.assets.samples. Code 25 = -1 is the live capture, which has
// nothing to read offline: the voice is silent.
//
// Estimated, because the Source contract does not carry them: the track pan (taken as centre) for the
// side each grain goes to, and the transport position for stretch (counted from the note's start).
// Missing: the second paraphonic note, and the sides bypassing the engine's filter.
import type { NoteStart, OwnSample, Source, SourceContext, SourceFrame, SourceSpec } from "./types.ts";

export const MAX_GRAINS = 16;
/** The device's sample rate; its sizes and times are counted in these samples. */
const DSP_RATE = 48000;
const DSP_BLOCK = 32;
/** Grain size knob (0..127) to samples at 48 kHz: 5..500 ms (granular_dsp.py:274). */
export const grainSizeSamples = (v: number): number => Math.round(240 * 100 ** (v / 127));
/** Gain per density 1..16 (granular_dsp.py:282). */
const grainGain = (density: number): number => 0.6 / Math.sqrt(density);
/** Attack and release of the window knob, in 1/256 of the grain (granular_dsp.py:286-291). */
export function grainWindow(w: number): [number, number] {
  const v = Math.min(100, Math.max(0, Math.round(w)));
  if (v <= 50) {
    const k = (v * 2519) >> 10;
    return [5 + k, 5 + k];
  }
  const k = ((v - 50) * 2519) >> 10;
  return [128 - k, 128 + k];
}
/** Stretch lengths in steps (vcf21.py:123). */
const STRETCH_STEPS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64];
const TICKS_PER_STEP = 6;
const SEED = 0x1234;

/** Codes (index = code - 1), with the granular meanings of codes 17..34. */
const C = {
  pitch: 16, size: 17, position: 18, density: 19, scan: 20, envPos: 21, zone: 22, lfoPos: 23, source: 24, mode: 25,
  lfoSize: 26, fine: 27, spread: 28, window: 29, posSpread: 32, revPitch: 33,
} as const;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

// One grain's fields in the flat state array.
const G_LEFT = 0, G_AGE = 1, G_ATT = 2, G_REL = 3, G_POS = 4, G_INC = 5, G_GAIN = 6, G_SIDE = 7, G_WORDS = 8;

class GranularSource implements Source {
  private readonly ctx: SourceContext;
  private readonly grains = new Float64Array(MAX_GRAINS * G_WORDS);
  private sample: OwnSample | null = null;
  private mono: Float32Array | null = null;
  private seed = SEED;
  private started = false;
  private newNote = false;
  private note = 60;
  private playhead = 0;
  private countdown = 0;
  private blockLeft = 0;
  private elapsed = 0;
  private readonly block: number;
  finished = false;

  // The zone of the current control block.
  private zone = 0;
  private zoneStart = 0;
  private size = 64;
  private density = 1;

  constructor(ctx: SourceContext) {
    this.ctx = ctx;
    this.block = Math.max(1, Math.round((DSP_BLOCK * ctx.sampleRate) / DSP_RATE));
  }

  /** Grains sounding now. */
  get activeGrains(): number {
    let n = 0;
    for (let g = 0; g < MAX_GRAINS; g++) if (this.grains[g * G_WORDS + G_LEFT]! > 0) n++;
    return n;
  }

  start(n: NoteStart): void {
    this.note = n.note;
    if (n.retrigger || !this.started) {
      this.newNote = true;
      this.blockLeft = 0;
      this.elapsed = 0;
    }
    this.started = true;
  }

  /** The track's VCA fades the voice; the grains go on under it. */
  release(): void {}

  reset(): void {
    this.grains.fill(0);
    this.seed = SEED;
    this.started = false;
    this.newNote = false;
    this.playhead = 0;
    this.countdown = 0;
    this.blockLeft = 0;
    this.elapsed = 0;
  }

  render(out: Float32Array, at: number, n: number, f: SourceFrame): void {
    this.run(out, null, at, n, f);
  }

  renderStereo(left: Float32Array, right: Float32Array, at: number, n: number, f: SourceFrame): void {
    this.run(left, right, at, n, f);
  }

  /** A 24-bit linear congruential step, returned as the raw word (granular_dsp.py:465). */
  private rnd(): number {
    this.seed = (this.seed * 0x0343fd + 0x269ec3) % 0x1000000;
    return this.seed;
  }

  /** The same word as a signed fraction -1..1. */
  private signed(word: number): number {
    return (word >= 0x800000 ? word - 0x1000000 : word) / 0x800000;
  }

  private selectSample(f: SourceFrame): boolean {
    const index = Math.round(f.codes[C.source]!);
    const s = index < 0 ? undefined : this.ctx.assets.samples?.get(index & 63);
    const data = s?.channels[0];
    // The device refuses anything under 256 samples (granular_dsp.py:483).
    if (!s || !data || data.length < 256) {
      this.sample = null;
      return false;
    }
    if (s !== this.sample) {
      this.sample = s;
      this.mono = data;
      this.grains.fill(0);
    }
    return true;
  }

  private control(f: SourceFrame): void {
    const L = this.mono!.length;
    const mode = Math.round(f.codes[C.mode]!);
    const stretch = mode === 2;
    let position = f.codes[C.position]!;
    let scan = f.codes[C.scan]!;
    let zoneKnob = f.codes[C.zone]!;
    if (stretch) {
      // The ARM replaces three values: scan frozen, smallest zone, the position walking with time.
      const k = clamp(Math.floor(((Math.round(scan) + 64) * STRETCH_STEPS.length) / 128), 0, STRETCH_STEPS.length - 1);
      const period = STRETCH_STEPS[k]! * TICKS_PER_STEP;
      const tickSeconds = 60 / (Math.max(1, this.ctx.bpm) * 4 * TICKS_PER_STEP);
      const tick = Math.floor(this.elapsed / this.ctx.sampleRate / tickSeconds) % period;
      const from = clamp(position, 0, 126);
      position = from + Math.floor(((126 - from) * tick) / period);
      scan = 0;
      zoneKnob = -64;
    }
    if (mode === 1) {
      // Slicer: 16 slices, note 36 the first (granular_dsp.py:497-500).
      this.zone = Math.floor(L / 16);
      this.zoneStart = this.zone * ((Math.round(this.note) - 36) & 15);
    } else {
      this.zone = Math.max(64, (L * (zoneKnob + 65)) / 128);
      this.zoneStart = ((L - this.zone) * position) / 128;
    }

    if (this.newNote) {
      this.countdown = 0;
      if (mode === 1) this.playhead = 0;
      this.newNote = false;
    }
    // Scan: v |v| / 64 source samples per device block, wrapped inside the zone.
    const step = ((scan * Math.abs(scan)) / 64) * (this.block / DSP_BLOCK) * (this.sample!.sampleRate / this.ctx.sampleRate);
    let ph = this.playhead + step;
    if (ph >= this.zone) {
      ph -= this.zone;
      if (ph >= this.zone) ph = 0;
    } else if (ph < 0) {
      ph += this.zone;
      if (ph < 0) ph = 0;
    }
    this.playhead = ph;

    const sizeKnob = (Math.round(f.codes[C.size]!) + 64) & 127;
    const size = grainSizeSamples(sizeKnob) * (1 + (f.codes[C.lfoSize]! / 64) * f.lfo);
    this.size = (Math.max(64, size) * this.ctx.sampleRate) / DSP_RATE;
    this.density = clamp(1 + Math.floor((Math.round(f.codes[C.density]!) * 154) / 1024), 1, MAX_GRAINS);

    // Spawn: at most 4 a block, and a debt is forgotten (granular_dsp.py:557-566).
    this.countdown -= this.block;
    const interval = this.size / this.density;
    for (let spawns = 4; spawns > 0 && this.countdown <= 0; spawns--) {
      this.spawn(f, mode === 1);
      this.countdown += interval;
    }
    if (this.countdown < 0) this.countdown = 0;
  }

  private spawn(f: SourceFrame, slicer: boolean): void {
    let slot = 0;
    while (slot < MAX_GRAINS && this.grains[slot * G_WORDS + G_LEFT]! > 0) slot++;
    if (slot === MAX_GRAINS) return;
    const L = this.mono!.length;

    // Pitch in semitones: knob (±24), fine in 1/64, the note (not in the slicer), the spray.
    let st = clamp(f.codes[C.pitch]!, -24, 24) + f.codes[C.fine]! / 64;
    if (!slicer) st += f.pitch - 60;
    const spray = this.signed(this.rnd());
    st += spray * (Math.max(0, f.codes[C.revPitch]!) / 64) * 24;
    st = clamp(st, -48, 36 + 63 / 64);
    const inc = 2 ** (st / 12) * (this.sample!.sampleRate / this.ctx.sampleRate);

    let length = this.size;
    let span = length * inc;
    if (span > L - 4) {
      span = L - 4;
      length = span / inc;
    }
    length = Math.max(1, Math.floor(length));

    const posSpread = this.signed(this.rnd()) * (f.codes[C.posSpread]! / 128) * (L / 2);
    const mod = (f.codes[C.envPos]! / 64) * f.env + (f.codes[C.lfoPos]! / 64) * f.lfo;
    const from = clamp(this.zoneStart + this.playhead + this.zone * mod + posSpread, 0, Math.max(0, L - 4 - span));

    // One random word decides both the direction and the side (granular_dsp.py:621-631).
    const word = this.rnd();
    const reverse = ((word & 0x7f0000) >> 16) < Math.max(0, -f.codes[C.revPitch]!) * 2;
    const width = Math.max(0, f.codes[C.spread]!) / 128;
    const side = (word & 0xffff) / 0x10000 < 0.5 ? width : -width;

    const [fa, fr] = grainWindow(f.codes[C.window]!);
    const attack = Math.max(1, Math.floor((length * fa) / 256));
    const release = Math.max(1, Math.floor((length * fr) / 256));
    const hold = Math.max(0, length - attack - release);

    const o = slot * G_WORDS, g = this.grains;
    g[o + G_LEFT] = attack + hold + release;
    g[o + G_AGE] = 0;
    g[o + G_ATT] = attack;
    g[o + G_REL] = release;
    g[o + G_POS] = reverse ? from + span : from;
    g[o + G_INC] = reverse ? -inc : inc;
    g[o + G_GAIN] = grainGain(this.density);
    g[o + G_SIDE] = side;
  }

  private grain(o: number, outL: Float32Array, outR: Float32Array | null, at: number, n: number): void {
    const g = this.grains, data = this.mono!;
    const attack = g[o + G_ATT]!, release = g[o + G_REL]!, inc = g[o + G_INC]!, gain = g[o + G_GAIN]!, side = g[o + G_SIDE]!;
    let left = g[o + G_LEFT]!, age = g[o + G_AGE]!, pos = g[o + G_POS]!;
    const run = Math.min(n, left);
    const last = data.length - 1;
    for (let i = at; i < at + run; i++) {
      // The trapezoid: up over the attack, flat, down over the release.
      const env = age < attack ? (age + 1) / attack : left <= release ? (left - 1) / release : 1;
      const p = pos < 0 ? 0 : pos > last ? last : pos;
      const k = Math.floor(p);
      const a = data[k]!;
      const x = (a + ((k < last ? data[k + 1]! : a) - a) * (p - k)) * env * gain;
      if (outR) {
        const s = x * side;
        outL[i]! += x - s;
        outR[i]! += x + s;
      } else outL[i]! += x;
      pos += inc;
      age++;
      left--;
    }
    g[o + G_LEFT] = left;
    g[o + G_AGE] = age;
    g[o + G_POS] = pos;
  }

  private run(outL: Float32Array, outR: Float32Array | null, at: number, n: number, f: SourceFrame): void {
    if (!this.started || !this.selectSample(f)) return;
    let done = 0;
    while (done < n) {
      if (this.blockLeft === 0) {
        this.control(f);
        this.blockLeft = this.block;
      }
      const step = Math.min(this.blockLeft, n - done);
      for (let g = 0; g < MAX_GRAINS; g++) {
        const o = g * G_WORDS;
        if (this.grains[o + G_LEFT]! > 0) this.grain(o, outL, outR, at + done, step);
      }
      this.blockLeft -= step;
      this.elapsed += step;
      done += step;
    }
  }
}

// VOICES.md:273-275: one voice whatever the mode, no glide.
export const GRANULAR_SOURCE: SourceSpec = {
  polyVoices: 1,
  unisonVoices: 1,
  monoOnly: true,
  ownAmp: false,
  glides: false,
  create: (ctx) => new GranularSource(ctx),
};
