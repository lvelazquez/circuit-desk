// VA-drum: the oscillator as a percussion voice.
// Behaviour from circuit-hacks-rc (MIT, (c) 2026 Ghillermo): docs/VOICES.md "VA-drum",
// tools/vcf21_dsp.py:856-864, :960-962 (envelopes, noise, random LFO) and :316-318 (per voice in poly).
//
// Split with synth.ts: the synth runs the voice's one-shot amplitude envelope (attack, then DEC down
// to nothing; the gate is ignored) and hands it in as frame.env, puts a random value in frame.lfo and
// runs the filter envelope (REL). This source applies the amplitude, its own pitch envelope (SUS) and
// the noise (LFO speed).
import { OscCore, oscSetup } from "./osc.ts";
import type { OscFrame } from "./osc.ts";
import { clamp, decayTau } from "./params.ts";
import type { NoteStart, Source, SourceContext, SourceSpec } from "./types.ts";

const SUSTAIN = 6, LRATE = 10;

/** The pitch and filter decays: the VCA table's coefficient squared, so twice as fast (vcf21_dsp.py:958). */
export const drumDecayTau = (knob: number): number => decayTau(knob) / 2;
/** The noise level from the LFO speed knob (-64..63), up to the oscillator's level (vcf21_dsp.py:960). */
export const drumNoiseLevel = (lrate: number): number => clamp((lrate + 64) / 128, 0, 1);
/** Where the pitch and filter envelopes start: the top, or the velocity (flags bit 3, vcf21_dsp.py:856-859). */
export const drumEnvStart = (engineBits: number, velocity: number): number => (engineBits & 2 ? velocity / 128 : 1);

class VaDrumSource implements Source {
  private readonly core: OscCore;
  private readonly ctx: SourceContext;
  private pitchEnv = 0;
  private amp = 0;
  private started = false;
  finished = true;

  constructor(ctx: SourceContext) {
    this.ctx = ctx;
    this.core = new OscCore(ctx.sampleRate, oscSetup(ctx.patch, false));
  }

  start(n: NoteStart): void {
    // Legato changes only the pitch: the envelopes keep running.
    if (!n.retrigger && !this.finished) return;
    if (!this.started) {
      this.core.reset(n.unison);
      this.started = true;
    }
    this.pitchEnv = drumEnvStart(this.ctx.patch.flags.engineBits, n.velocity);
    this.finished = false;
  }

  /** A hit carries on to its end. */
  release(): void {}

  reset(): void {
    this.started = false;
    this.finished = true;
    this.pitchEnv = this.amp = 0;
    this.core.reset(0);
  }

  render(out: Float32Array, at: number, n: number, f: OscFrame): void {
    if (!this.started) return;
    const from = this.amp;
    this.amp = f.env;
    if (from <= 0 && this.amp <= 0) {
      this.finished = true;
      return;
    }
    this.core.render(out, at, n, f, this.pitchEnv, drumNoiseLevel(f.codes[LRATE]!), from, this.amp);
    this.pitchEnv *= Math.exp(-n / (this.ctx.sampleRate * drumDecayTau(f.codes[SUSTAIN]!)));
  }
}

// VOICES.md "Voices per engine": as the oscillator. The loudness is each voice's own.
export const VADRUM_SOURCE: SourceSpec = {
  polyVoices: 4,
  unisonVoices: 4,
  monoOnly: false,
  ownAmp: true,
  glides: true,
  create: (ctx) => new VaDrumSource(ctx),
};
