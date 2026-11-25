import { initOwnPatchBytes, parseOwnPatch } from "@circuit-desk/patch";
import { describe, expect, it } from "vitest";
import type { OwnAssets, SourceContext, SourceFrame } from "./types.ts";
import { osc2Ratio } from "./params.ts";
import { WAVETABLE_SOURCE, bandLimitFrame, sampleCycle } from "./wavetable.ts";

const SR = 48000;
const cycle = (harmonic: number): Float32Array => Float32Array.from({ length: 128 }, (_, i) => Math.sin((2 * Math.PI * harmonic * i) / 128));

function context(frameIds: number[], assets: OwnAssets): SourceContext {
  const patch = parseOwnPatch(initOwnPatchBytes())!;
  patch.wavetable = { state: "ok", on: true, frames: frameIds.length, frameIds };
  patch.flags.dual = false;
  return { sampleRate: SR, bpm: 120, patch, fm8: null, assets };
}
/** Nova table 0 (stock wave 14): a fundamental and a 5th harmonic. */
const twoFrames = () => context([0, 1], { wavetables: new Map([[14, [cycle(1), cycle(5)]]]) });

function render(ctx: SourceContext, set: Record<number, number>, pitch = 69, n = 4800, env = 0, lfo = 0): Float32Array {
  const codes = new Float64Array(34);
  for (const [code, v] of Object.entries({ 20: 50, ...set })) codes[Number(code) - 1] = v;
  const f: SourceFrame = { pitch, codes, env, lfo, gate: true };
  const s = WAVETABLE_SOURCE.create(ctx), out = new Float32Array(n);
  s.start({ note: pitch, velocity: 100, retrigger: true, unison: 0 });
  s.render(out, 0, n, f);
  return out;
}
/** Amplitude at `hz` over the whole buffer. */
function at(x: Float32Array, hz: number): number {
  let a = 0, b = 0;
  x.forEach((v, i) => { a += v * Math.cos((2 * Math.PI * hz * i) / SR); b += v * Math.sin((2 * Math.PI * hz * i) / SR); });
  return (2 * Math.hypot(a, b)) / x.length;
}

describe("wavetable engine", () => {
  it("changes the spectrum with position, envelope and LFO", () => {
    const low = render(twoFrames(), { 19: 0 });
    expect(at(low, 440)).toBeCloseTo(1, 2);
    expect(at(low, 2200)).toBeLessThan(0.01);
    for (const high of [
      render(twoFrames(), { 19: 126 }),
      render(twoFrames(), { 19: 0, 25: 63 }, 69, 4800, 1),
      render(twoFrames(), { 19: 0, 26: 63 }, 69, 4800, 0, 1),
    ]) {
      expect(at(high, 2200)).toBeGreaterThan(0.95);
      expect(at(high, 440)).toBeLessThan(0.05);
    }
  });

  it("adds the oscillator engine's sub, an octave down", () => {
    const ctx = twoFrames();
    // [LFO>sub, LFO>noise, noise level, env>noise, sub level, env>sub]: sub full, noise none.
    ctx.patch.oneOsc = { state: "ok", values: [0, 0, -64, 0, 63, 0] };
    expect(at(render(ctx, { 19: 0 }), 220)).toBeGreaterThan(0.9);
    expect(at(render(twoFrames(), { 19: 0 }), 220)).toBeLessThan(0.01);
  });

  it("bends the wave with the warp", () => {
    expect(at(render(twoFrames(), { 19: 0, 20: 50 }), 880)).toBeLessThan(0.01);
    expect(at(render(twoFrames(), { 19: 0, 20: 90 }), 880)).toBeGreaterThan(0.1);
  });

  it("drops the harmonics that would pass Nyquist", () => {
    const saw = Float32Array.from({ length: 128 }, (_, i) => i / 64 - 1);
    const ctx = context([0], { wavetables: new Map([[14, [saw]]]) });
    const hz = 440 * 2 ** ((108 - 69) / 12); // 4186 Hz: the 6th harmonic is already over 24 kHz
    const out = render(ctx, {}, 108, 48000);
    // Where harmonics 7 and 8 would fold back to.
    expect(at(out, SR - 7 * hz)).toBeLessThan(0.01);
    expect(at(out, SR - 8 * hz)).toBeLessThan(0.01);
    expect(at(out, hz)).toBeGreaterThan(0.4);
  });

  it("makes finite stand-in frames without assets, dual and warped to the ends", () => {
    const ctx = context([54, 55, 62], {});
    ctx.patch.flags.dual = true;
    for (const shape of [0, 100]) {
      const out = render(ctx, { 19: 70, 20: shape, 29: 126, 30: shape, 31: 64, 27: 20 }, 40);
      expect(out.every((v) => Number.isFinite(v) && Math.abs(v) < 2)).toBe(true);
      expect(out.some((v) => Math.abs(v) > 0.05)).toBe(true);
    }
  });

  it("takes a sample's single cycle at the note's pitch", () => {
    const data = Float32Array.from({ length: 8000 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * i) / 200) + 0.1);
    const sample = { sampleRate: SR, channels: [data] };
    const c = sampleCycle(sample);
    expect(Math.max(...c)).toBeCloseTo(1, 1);
    expect(bandLimitFrame(c).every(Number.isFinite)).toBe(true);
    const ctx = context([144 + 9], { samples: new Map([[9, sample]]) });
    expect(at(render(ctx, {}), 440)).toBeGreaterThan(0.9);
  });

  it("stays silent for a sample frame without its sample", () => {
    expect(render(context([150], {}), {}).every((v) => v === 0)).toBe(true);
  });

  it("maps OSC 2's TUNE to ratios", () => {
    expect([-64, -33, -32, -1, 0, 1, 63].map(osc2Ratio)).toEqual([0.25, 0.25, 0.5, 0.5, 1, 2, 31]);
  });
});
