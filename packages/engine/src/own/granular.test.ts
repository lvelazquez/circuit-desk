import { initOwnPatchBytes, parseOwnPatch } from "@circuit-desk/patch";
import { describe, expect, it } from "vitest";
import { GRANULAR_SOURCE, MAX_GRAINS, grainSizeSamples, grainWindow } from "./granular.ts";
import type { OwnSample, Source, SourceContext, SourceFrame } from "./types.ts";

const SR = 48000;
/** 16 slices, slice k holding the constant (k + 1) / 20. */
const sliced: OwnSample = { sampleRate: SR, channels: [Float32Array.from({ length: 32000 }, (_, i) => (Math.floor(i / 2000) + 1) / 20)] };

function context(): SourceContext {
  return { sampleRate: SR, bpm: 120, patch: parseOwnPatch(initOwnPatchBytes())!, fm8: null, assets: { samples: new Map([[2, sliced]]) } };
}
/** A granular frame; the defaults read sample 2 with short grains and a triangle window. */
function frame(set: Record<number, number> = {}, pitch = 60): SourceFrame {
  const codes = new Float64Array(34);
  for (const [code, v] of Object.entries({ 18: -32, 25: 2, 30: 50, 20: 50, ...set })) codes[Number(code) - 1] = v;
  return { pitch, codes, env: 1, lfo: 0.5, gate: true };
}
const start = (note = 60) => ({ note, velocity: 100, retrigger: true, unison: 0 });
function render(set: Record<number, number>, note = 60, n = 9600, chunk = 64) {
  const s = GRANULAR_SOURCE.create(context()), l = new Float32Array(n), r = new Float32Array(n);
  s.start(start(note));
  for (let at = 0; at < n; at += chunk) s.renderStereo!(l, r, at, Math.min(chunk, n - at), frame(set, note));
  return { s: s as Source & { activeGrains: number }, l, r };
}
const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

describe("granular engine", () => {
  it("ports the size and window tables", () => {
    expect(grainSizeSamples(0)).toBe(240);
    expect(grainSizeSamples(127)).toBe(24000);
    expect(grainWindow(0)).toEqual([5, 5]);
    expect(grainWindow(100)).toEqual([6, 250]);
  });

  it("plays the slice of the note, from note 36", () => {
    // Density 1: one grain, gain 0.6, so the plateau names the slice.
    for (const [note, slice] of [[36, 0], [41, 5], [52, 0]] as const) {
      const { l } = render({ 26: 1, 20: 0, 30: 0 }, note, 200);
      expect(peak(l)).toBeCloseTo((0.6 * (slice + 1)) / 20, 4);
    }
  });

  it("moves through the sample with position", () => {
    expect(peak(render({ 19: 126, 23: -64 }).l)).toBeGreaterThan(peak(render({ 19: 0, 23: -64 }).l) * 4);
  });

  it("never holds more than 16 grains and stays finite under every spread", () => {
    const { s, l, r } = render({ 18: 63, 20: 100, 28: 63, 29: 126, 33: 127, 34: 63, 21: 63, 22: 63, 24: 63, 27: 63, 17: 24 }, 96, 96000);
    expect(s.activeGrains).toBeGreaterThan(0);
    expect(s.activeGrains).toBeLessThanOrEqual(MAX_GRAINS);
    for (const x of [l, r]) {
      expect(x.every(Number.isFinite)).toBe(true);
      expect(peak(x)).toBeLessThan(MAX_GRAINS * 1.2);
    }
  });

  it("repeats exactly, whatever the block size, and after a reset", () => {
    const set = { 29: 100, 33: 80, 34: -30 };
    const a = render(set, 60, 4800, 64), b = render(set, 60, 4800, 17);
    expect(b.l).toEqual(a.l);
    expect(b.r).toEqual(a.r);
    a.s.reset();
    a.s.start(start());
    const again = new Float32Array(4800), r = new Float32Array(4800);
    for (let at = 0; at < 4800; at += 64) a.s.renderStereo!(again, r, at, Math.min(64, 4800 - at), frame(set));
    expect(again).toEqual(b.l);
  });

  it("is centred without spread, and wide with it", () => {
    const mono = render({}), wide = render({ 29: 126 });
    expect(mono.r).toEqual(mono.l);
    expect(wide.r).not.toEqual(wide.l);
  });

  it("walks the position in stretch mode", () => {
    // One step is 125 ms at 120 BPM, so the position nears the end by 6000 samples; 64 steps barely move.
    const short = render({ 26: 2, 19: 0, 21: -64 }, 60, 6000).l;
    const long = render({ 26: 2, 19: 0, 21: 63 }, 60, 6000).l;
    expect(peak(short.subarray(5000))).toBeGreaterThan(peak(long.subarray(5000)) * 2);
  });

  it("is silent for the capture source", () => {
    expect(peak(render({ 25: -1 }).l)).toBe(0);
  });
});
