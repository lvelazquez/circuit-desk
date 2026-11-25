// The contract of the CIRCUIT-HACKS own-synth preview (MIDI 1 / 2). Pure DSP: no DOM, no Web Audio,
// so it runs in an AudioWorklet and in Node tests.
//
//   OwnSynth (synth.ts)  one MIDI track: voice modes, ADSR, LFO, matrix, filter, effect, VCA.
//   Source   (this file) the sound generator of ONE voice; one implementation per engine.
//
// Behaviour follows circuit-hacks-rc (MIT, (c) 2026 Ghillermo): docs/VOICES.md and the builder tools
// under tools/. It is a re-implementation from the documented behaviour, not the DSP code.
import type { Fm8Record, OwnEngine, OwnPatch } from "@circuit-desk/patch";

/** Sample data a source may read. Mono or stereo PCM in -1..1. */
export interface OwnSample {
  sampleRate: number;
  channels: readonly Float32Array[];
}

/** What the project / pack gives an engine. Everything is optional: a source stays silent without it. */
export interface OwnAssets {
  /** Pack samples by index 0..63 (the sample engine, the granular's drum sources). */
  samples?: ReadonlyMap<number, OwnSample>;
  /** The sample each drum track plays (Drum 1..4), as pack indexes. */
  drumSamples?: readonly number[];
  /** Nova wavetable frames by wave index (13..29 style ids), each a list of single cycles. */
  wavetables?: ReadonlyMap<number, readonly Float32Array[]>;
}

export interface SourceContext {
  sampleRate: number;
  bpm: number;
  patch: OwnPatch;
  fm8: Fm8Record | null;
  assets: OwnAssets;
}

/**
 * The per-block state a source renders from. `codes` holds codes 1..34 at index code - 1, already
 * with automation and the modulation matrix applied (fractional values allowed, clamped to range).
 */
export interface SourceFrame {
  /** MIDI note number, fractional: glide and unison detune applied, NOT the engine's own TUNE / FINE / LFO / env. */
  pitch: number;
  codes: Float64Array;
  /** The track (or, for per-voice engines, the voice) ADSR, 0..1. */
  env: number;
  /** The LFO, -1..1. */
  lfo: number;
  /** True while the key is held. */
  gate: boolean;
}

export interface NoteStart {
  /** The key that was played (60 = C3). */
  note: number;
  /** 1..127. */
  velocity: number;
  /** False for legato / glide changes: keep envelopes and phases running. */
  retrigger: boolean;
  /** 0..n-1 among the voices started for the same key (unison). */
  unison: number;
  /** For a step's sample flip: a pack sample index. */
  sample?: number;
}

export interface Source {
  start(n: NoteStart): void;
  release(): void;
  /** Writes (adds) `n` samples starting at out[at]. Mono, roughly -1..1 for one voice at full level. */
  render(out: Float32Array, at: number, n: number, f: SourceFrame): void;
  /** Adds to a right channel as well, for stereo engines; when present it is used instead of render. */
  renderStereo?(left: Float32Array, right: Float32Array, at: number, n: number, f: SourceFrame): void;
  /** True once the source has nothing left to say (only meaningful when it owns its amplitude). */
  readonly finished: boolean;
  /** Silence at once and forget all state. */
  reset(): void;
}

export interface SourceSpec {
  /** Most voices in poly mode (VOICES.md "Voices per engine"). */
  polyVoices: number;
  /** Voices a unison mode stacks. */
  unisonVoices: number;
  /** Only one voice whatever the mode (granular, line in). */
  monoOnly: boolean;
  /** The source shapes its own loudness (FM, VA-drum, sample): the VCA stays open for it. */
  ownAmp: boolean;
  glides: boolean;
  create(ctx: SourceContext): Source;
}

/** Engines register here (sources.ts collects them). */
export type SourceRegistry = Partial<Record<OwnEngine, SourceSpec>>;

/** Everything OwnSynth needs to be (re)configured; structured-cloneable, so it can go to a worklet. */
export interface OwnSynthSetup {
  /** The 172-byte record (packages/patch parseOwnPatch). */
  pad: Uint8Array;
  /** The 8-operator FM record (224 B), when there is one. */
  fm8?: Uint8Array | null;
  bpm: number;
  assets?: OwnAssets;
}

/** The public surface of synth.ts, which the engine host drives. */
export interface OwnSynthApi {
  setup(s: OwnSynthSetup): void;
  noteOn(frame: number, note: number, velocity: number, sample?: number): void;
  noteOff(frame: number, note: number): void;
  /** A knob or automation lane moved a code (1..34) to `value`, in the code's own range. */
  setCode(frame: number, code: number, value: number): void;
  /** A drum hit (0..3), for the matrix's "Drum hit" source. */
  drumHit(frame: number, drum: number): void;
  silence(frame: number): void;
  /** Renders left.length frames starting at `startFrame` (written, not added). */
  process(left: Float32Array, right: Float32Array, startFrame: number): void;
}
