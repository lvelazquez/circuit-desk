import { initOwnPatchBytes, parseOwnPatch } from "@circuit-desk/patch";
import { describe, expect, it } from "vitest";
import { SAMPLE_SOURCE, sampleStereoDistance } from "./sample.ts";
import type { OwnSample, SourceContext, SourceFrame } from "./types.ts";

const SR = 48000;
const sine = (hz: number, length: number): OwnSample => ({
  sampleRate: SR,
  channels: [Float32Array.from({ length }, (_, i) => Math.sin((2 * Math.PI * hz * i) / SR))],
});
const dc = (v: number, length: number): OwnSample => ({ sampleRate: SR, channels: [new Float32Array(length).fill(v)] });

function context(samples: [number, OwnSample][]): SourceContext {
  return { sampleRate: SR, bpm: 120, patch: parseOwnPatch(initOwnPatchBytes())!, fm8: null, assets: { samples: new Map(samples) } };
}
function frame(set: Record<number, number> = {}, pitch = 60): SourceFrame {
  const codes = new Float64Array(34);
  for (const [code, v] of Object.entries(set)) codes[Number(code) - 1] = v;
  return { pitch, codes, env: 1, lfo: 0, gate: true };
}
const crossings = (x: Float32Array): number => x.reduce((n, v, i) => n + (i > 0 && x[i - 1]! <= 0 && v > 0 ? 1 : 0), 0);
const start = { note: 60, velocity: 100, retrigger: true, unison: 0 };

describe("sample engine", () => {
  it("plays C3 as recorded and an octave up twice as fast", () => {
    const ctx = context([[0, sine(480, SR)]]);
    for (const [pitch, tune, cycles] of [[60, 0, 48], [72, 0, 96], [60, 12, 96]] as const) {
      const s = SAMPLE_SOURCE.create(ctx), out = new Float32Array(4800);
      s.start(start);
      s.render(out, 0, out.length, frame({ 17: tune }, pitch));
      expect(Math.abs(crossings(out) - cycles)).toBeLessThanOrEqual(1);
    }
  });

  it("is a one-shot: ignores release and finishes at the end", () => {
    const s = SAMPLE_SOURCE.create(context([[0, dc(0.5, 1000)]])), out = new Float32Array(2000);
    s.start(start);
    s.release();
    s.render(out, 0, 500, frame());
    expect(s.finished).toBe(false);
    s.render(out, 500, 1500, frame());
    expect(s.finished).toBe(true);
    expect(out[999]).toBeCloseTo(0.5);
    expect(out[1000]).toBe(0);
  });

  it("puts N left and N + 1 right, and lasts as long as the longer", () => {
    const s = SAMPLE_SOURCE.create(context([[3, dc(0.5, 100)], [4, dc(-0.25, 300)]]));
    const l = new Float32Array(400), r = new Float32Array(400);
    s.start(start);
    s.renderStereo!(l, r, 0, 400, frame({ 19: 126, 25: 3 }));
    expect([l[10], r[10]]).toEqual([0.5, -0.25]);
    expect([l[200], r[200]]).toEqual([0, -0.25]);
    expect(r[350]).toBe(0);
    expect(s.finished).toBe(true);
  });

  it("is mono at width 0 and takes a step's sample flip", () => {
    const s = SAMPLE_SOURCE.create(context([[0, dc(0.5, 100)], [7, dc(0.25, 100)]]));
    const l = new Float32Array(10), r = new Float32Array(10);
    s.start({ ...start, sample: 7 });
    s.renderStereo!(l, r, 0, 10, frame());
    expect([l[0], r[0]]).toEqual([0.25, 0.25]);
  });

  it("stays silent for the capture and for a missing sample", () => {
    for (const code of [-1, 40]) {
      const s = SAMPLE_SOURCE.create(context([[0, dc(1, 10)]])), out = new Float32Array(10);
      s.start(start);
      s.render(out, 0, 10, frame({ 25: code }));
      expect(out.every((v) => v === 0)).toBe(true);
      expect(s.finished).toBe(true);
    }
  });

  it("reads the stereo distance only from a well-formed block", () => {
    const raw = new Uint8Array(172).fill(0xff);
    expect(sampleStereoDistance(raw)).toBe(1);
    raw.set([0xb5, 5, (0x5a + 0xb5 + 5) & 0xff], 121);
    expect(sampleStereoDistance(raw)).toBe(5);
  });
});
