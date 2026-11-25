// A reference scenario rendered by the own-synth preview, and how far it is from the reference.
import { readFileSync } from "node:fs";
import { initOwnPatchBytes, OWN_BLOCKS, parseFm8Record, parseOwnPatch, sealOwnBlock, sealOwnPatch } from "@circuit-desk/patch";
import { FM_SOURCE } from "../../packages/engine/src/own/fm.ts";
import { OSC_SOURCE } from "../../packages/engine/src/own/osc.ts";
import { SOURCE_LEVEL } from "../../packages/engine/src/own/params.ts";
import { OwnSynth } from "../../packages/engine/src/own/synth.ts";
import { VADRUM_SOURCE } from "../../packages/engine/src/own/vadrum.ts";
import type { Source, SourceSpec } from "../../packages/engine/src/own/types.ts";

export interface Scenario {
  name: string;
  note?: number;
  velocity?: number;
  blocks?: number;
  releaseBlock?: number;
  /** "impulse", "noise" or "sine:<Hz>" fed into the chain instead of the oscillators. */
  input?: string;
  level?: number;
  /** The device flags of the oscillator block: 2 = two oscillators, 4 = VA-drum. */
  dflags?: number;
  /** Code number -> value; the type knobs (13, 16) as their 0..127 position. */
  codes?: Record<string, number>;
}

const SR = 48_000;
const BLOCK = 32;

export const loadScenarios = (path: string): Scenario[] => JSON.parse(readFileSync(path, "utf8")) as Scenario[];

/** The same input as render.py's (its noise generator is Python's, so noise scenarios compare levels only). */
function inputSignal(sc: Scenario, n: number): Float32Array {
  const level = sc.level ?? 0.25, out = new Float32Array(n);
  if (sc.input === "impulse") out[64] = level;
  else {
    const hz = Number(sc.input!.split(":")[1]);
    for (let i = 0; i < n; i++) out[i] = level * Math.sin((2 * Math.PI * hz * i) / SR);
  }
  return out;
}

/** A source that plays `signal` into the chain at exactly its level (the synth halves its sources). */
function player(signal: Float32Array): SourceSpec {
  let at = 0;
  const source: Source = {
    finished: false,
    start: () => {},
    release: () => {},
    reset: () => { at = 0; },
    render: (out, from, n) => {
      for (let i = 0; i < n; i++) out[from + i]! += 2 * (signal[at++] ?? 0);
    },
  };
  return { polyVoices: 1, unisonVoices: 1, monoOnly: false, ownAmp: false, glides: false, create: () => source };
}

export function renderPreview(sc: Scenario): Float32Array {
  const blocks = sc.blocks ?? 128, n = blocks * BLOCK;
  const pad = initOwnPatchBytes();
  const codes: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 40, 7: 127, 8: 0, 9: 0, 10: 64, 11: 20, 12: 0, 13: 0, 15: 0, 16: 0, 19: 84 };
  for (let c = 17; c <= 34; c++) codes[c] ??= 0;
  Object.assign(codes, { 29: 84, 31: 64, 33: 64 });
  for (const [c, v] of Object.entries(sc.codes ?? {})) codes[Number(c)] = v;
  for (const [c, v] of Object.entries(codes)) pad[5 + Number(c)] = v & 0xff;
  pad.set([0xb6, 0x50, 48, 40], OWN_BLOCKS.voice.at); // mono, retrigger: the reference is one voice
  const drum = ((sc.dflags ?? 0) & 4) !== 0, dual = ((sc.dflags ?? 0) & 2) !== 0;
  pad[4] = 0x03 | (drum ? 0x04 : 0) | (dual ? 0x10 : 0);
  // The depths block, all zero: without it a patch carries the old FM scale (oscmod.py:13-15).
  pad.set([0xc4, 0, 0, 0, 0, 0, 0], OWN_BLOCKS.oscMod.at);
  sealOwnBlock(pad, "oscMod");
  sealOwnPatch(pad);
  const synth = new OwnSynth(SR, { osc: sc.input ? player(inputSignal(sc, n)) : OSC_SOURCE, "va-drum": VADRUM_SOURCE });
  synth.setup({ pad, bpm: 120 });
  synth.noteOn(0, sc.note ?? 60, sc.velocity ?? 127);
  if (sc.releaseBlock !== undefined) synth.noteOff(sc.releaseBlock * BLOCK, sc.note ?? 60);
  const l = new Float32Array(n), r = new Float32Array(n);
  synth.process(l, r, 0);
  return l;
}

export interface FmReference {
  file: string;
  note: number;
  velocity: number;
  ticks: number;
  samples: number[];
}

/** The parts of the FM voice that freezing it has to reach. */
interface FmInner {
  tick: () => boolean;
  phase: Float64Array;
  amp: Float64Array;
  y1: Float64Array;
  y2: Float64Array;
  noiseLevel: number;
}

/**
 * The preview's FM voice as fm.py freezes the device's: `ticks` ms of envelopes, then the operators
 * from phase 0 with those amplitudes. `record` is a .ctm file. Returns what the voice puts into the
 * chain, at the device's scale.
 */
export function renderFmFrozen(record: Uint8Array, ref: Pick<FmReference, "note" | "velocity" | "ticks">, length: number): Float32Array {
  const patch = parseOwnPatch(record.subarray(0, 172))!;
  const fm8 = parseFm8Record(record.subarray(172))!;
  const voice = FM_SOURCE.create({ sampleRate: SR, bpm: 120, patch, fm8, assets: {} });
  const codes = new Float64Array(34);
  codes[19] = 50; // SHAPE neutral: brightness 1
  const frame = { pitch: ref.note, codes, env: 0, lfo: 0, gate: true };
  voice.start({ note: ref.note, velocity: ref.velocity, retrigger: true, unison: 0 });
  const warmUp = ref.ticks * (SR / 1000);
  voice.render(new Float32Array(warmUp), 0, warmUp, frame);
  const inner = voice as unknown as FmInner;
  inner.tick = () => true;
  inner.noiseLevel = 0; // core 0 adds the noise, so the reference has none
  for (const a of [inner.phase, inner.amp, inner.y1, inner.y2]) a.fill(0);
  const out = new Float32Array(length);
  voice.render(out, 0, length, frame);
  for (let i = 0; i < length; i++) out[i]! *= SOURCE_LEVEL;
  return out;
}

export interface Comparison {
  name: string;
  /** [reference, preview]. */
  peak: [number, number];
  rms: [number, number];
  /** Preview over reference, RMS. */
  levelDb: number;
  /** RMS of (preview - reference) against the reference's; phases that run free make this large. */
  differenceDb: number;
}

export function compareScenario(sc: Scenario, reference: ArrayLike<number>): Comparison {
  const preview = renderPreview(sc);
  const n = Math.min(preview.length, reference.length);
  let pa = 0, pb = 0, a2 = 0, b2 = 0, d2 = 0;
  // The first two blocks are left out: the preview fades a new voice in.
  for (let i = 2 * BLOCK; i < n; i++) {
    const a = reference[i]!, b = preview[i]!;
    pa = Math.max(pa, Math.abs(a));
    pb = Math.max(pb, Math.abs(b));
    a2 += a * a;
    b2 += b * b;
    d2 += (a - b) * (a - b);
  }
  const m = n - 2 * BLOCK;
  return {
    name: sc.name,
    peak: [pa, pb],
    rms: [Math.sqrt(a2 / m), Math.sqrt(b2 / m)],
    levelDb: 10 * Math.log10(b2 / a2),
    differenceDb: 10 * Math.log10(d2 / a2 + 1e-12),
  };
}
