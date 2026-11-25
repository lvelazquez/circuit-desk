// The sample engine of the CIRCUIT-HACKS own synth: one voice of a pack sample, one-shot.
//
// Behaviour from circuit-hacks-rc (MIT, (c) 2026 Ghillermo), re-implemented from:
//   docs/VOICES.md:137-143 (C3 as recorded, plays to its end, stereo pair, sample flip)
//   tools/vcf21_dsp.py:88-93 + :1275-1358 (rate from NOTE + TUNE, linear interpolation, code 25)
//   tools/vcf21_dsp.py:559-603 (stereo as mid / side, width = WAVE, first sample on the left)
//   tools/smst.py:1-13 (the second sample is N + K mod 64, K stored at padding + 121)
//
// Assets: ctx.assets.samples by pack index 0..63. Code 25 = -1 means the live capture, which does
// not exist offline: the voice is silent. A multi-channel OwnSample is mixed to mono, because a pack
// slot on the device is mono (a stereo pair is two slots).
import type { NoteStart, OwnSample, Source, SourceContext, SourceFrame, SourceSpec } from "./types.ts";

/** Codes, as indexes into SourceFrame.codes. */
const TUNE = 16, WIDTH = 18, SAMPLE = 24;
/** WAVE stops at 126, which is the full width (vcf21_dsp.py:576-579). */
const FULL_WIDTH = 126;
const K_AT = 121, K_TAG = 0xb5;

/** The right sample's distance from the left one (smst.py:11-12); 1 when the patch has none. */
export function sampleStereoDistance(raw: Uint8Array): number {
  const tag = raw[K_AT], k = raw[K_AT + 1] ?? 0;
  return tag === K_TAG && raw[K_AT + 2] === ((0x5a + K_TAG + k) & 0xff) ? k & 63 : 1;
}

class Side {
  data: readonly Float32Array[] | null = null;
  pos = 0;
  length = 0;
  /** Source samples per output sample at ratio 1. */
  rateScale = 1;

  load(s: OwnSample | undefined, sampleRate: number): void {
    this.data = s && s.channels.length > 0 ? s.channels : null;
    this.length = this.data ? this.data[0]!.length : 0;
    this.rateScale = s ? s.sampleRate / sampleRate : 1;
    this.pos = 0;
  }

  get done(): boolean { return this.pos >= this.length; }

  /** The next sample, linearly interpolated; silence past the end (the shorter side of a pair waits). */
  next(ratio: number): number {
    const d = this.data;
    if (!d || this.pos >= this.length) return 0;
    const i = Math.floor(this.pos), f = this.pos - i;
    let a = 0, b = 0;
    for (let c = 0; c < d.length; c++) {
      const ch = d[c]!;
      a += ch[i] ?? 0;
      b += ch[i + 1] ?? 0;
    }
    this.pos += ratio * this.rateScale;
    return (a + (b - a) * f) / d.length;
  }
}

class SampleSource implements Source {
  private readonly ctx: SourceContext;
  private readonly distance: number;
  private readonly left = new Side();
  private readonly right = new Side();
  private stereo = false;
  /** A note started and its sample is not chosen yet (code 25 is only known at render). */
  private pending = false;
  private flip: number | undefined;
  private playing = false;
  finished = true;

  constructor(ctx: SourceContext) {
    this.ctx = ctx;
    this.distance = sampleStereoDistance(ctx.patch.raw);
  }

  start(n: NoteStart): void {
    // Legato and glide only move the pitch of what is already sounding.
    if (!n.retrigger && (this.playing || this.pending)) return;
    this.flip = n.sample;
    this.pending = true;
    this.playing = false;
    this.finished = false;
  }

  /** One-shot: the key going up changes nothing (VOICES.md:141). */
  release(): void {}

  reset(): void {
    this.pending = false;
    this.playing = false;
    this.stereo = false;
    this.finished = true;
  }

  render(out: Float32Array, at: number, n: number, f: SourceFrame): void {
    this.run(out, null, at, n, f);
  }

  renderStereo(left: Float32Array, right: Float32Array, at: number, n: number, f: SourceFrame): void {
    this.run(left, right, at, n, f);
  }

  /** Which sample (and which second one) this note plays, decided once as on the device. */
  private choose(f: SourceFrame): void {
    this.pending = false;
    const samples = this.ctx.assets.samples;
    const index = Math.round(this.flip ?? f.codes[SAMPLE]!);
    const first = index < 0 ? undefined : samples?.get(index & 63);
    this.left.load(first, this.ctx.sampleRate);
    const second = f.codes[WIDTH]! > 0 && index >= 0 ? samples?.get((index + this.distance) & 63) : undefined;
    this.right.load(second, this.ctx.sampleRate);
    this.stereo = this.left.data !== null && this.right.data !== null;
    this.playing = !this.left.done || (this.stereo && !this.right.done);
    this.finished = !this.playing;
  }

  private run(outL: Float32Array, outR: Float32Array | null, at: number, n: number, f: SourceFrame): void {
    if (this.pending) this.choose(f);
    if (!this.playing) return;
    // Only NOTE + TUNE move the sample's pitch (vcf21_dsp.py:89): no FINE, LFO or envelope.
    const pitch = Math.min(127, Math.max(0, f.pitch + f.codes[TUNE]!));
    const ratio = 2 ** ((pitch - 60) / 12);
    const width = Math.min(1, Math.max(0, f.codes[WIDTH]! / FULL_WIDTH));
    for (let i = at; i < at + n; i++) {
      let mid = this.left.next(ratio), side = 0;
      if (this.stereo) {
        const r = this.right.next(ratio);
        side = ((mid - r) / 2) * width;
        mid = (mid + r) / 2;
      }
      outL[i]! += outR ? mid + side : mid;
      if (outR) outR[i]! += mid - side;
    }
    if (this.left.done && (!this.stereo || this.right.done)) {
      this.playing = false;
      this.finished = true;
    }
  }
}

// VOICES.md:263-275: 4 voices in poly, unisons play 1, no glide.
export const SAMPLE_SOURCE: SourceSpec = {
  polyVoices: 4,
  unisonVoices: 1,
  monoOnly: false,
  ownAmp: true,
  glides: false,
  create: (ctx) => new SampleSource(ctx),
};
