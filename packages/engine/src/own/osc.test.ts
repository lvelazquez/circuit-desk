import { describe, expect, it } from "vitest";
import { initOwnPatchBytes, parseOwnPatch } from "@circuit-desk/patch";
import type { OwnPatch } from "@circuit-desk/patch";
import { OSC_SOURCE, legacyFmCode } from "./osc.ts";
import type { OscFrame } from "./osc.ts";
import { osc2Ratio } from "./params.ts";

const SR = 48_000;

function patch(dual: boolean): OwnPatch {
  const p = parseOwnPatch(initOwnPatchBytes())!;
  return { ...p, flags: { ...p.flags, dual }, oscMod: { state: "ok", depths: [0, 0, 0, 0, 0, 0] } };
}

/** Codes 17..34 neutral: sine, SHAPE at the centre, OSC 1 only, no FM. */
function codes(over: Record<number, number> = {}): Float64Array {
  const c = new Float64Array(34);
  for (const [k, v] of Object.entries({ 20: 50, 30: 50, 33: 64, ...over })) c[Number(k) - 1] = v;
  return c;
}

function render(p: OwnPatch, c: Float64Array, o: { pitch2?: number; env?: number } = {}, seconds = 0.5): Float32Array {
  const s = OSC_SOURCE.create({ sampleRate: SR, bpm: 120, patch: p, fm8: null, assets: {} });
  const out = new Float32Array(Math.round(seconds * SR));
  const f: OscFrame = { pitch: 69, codes: c, env: o.env ?? 0, lfo: 0, gate: true };
  if (o.pitch2 !== undefined) f.pitch2 = o.pitch2;
  s.start({ note: 69, velocity: 100, retrigger: true, unison: 0 });
  for (let at = 0; at < out.length; at += 32) s.render(out, at, Math.min(32, out.length - at), f);
  return out;
}

function level(x: Float32Array, hz: number): number {
  let re = 0, im = 0;
  for (let i = 0; i < x.length; i++) {
    const w = (2 * Math.PI * hz * i) / SR;
    re += x[i]! * Math.cos(w);
    im += x[i]! * Math.sin(w);
  }
  return (2 * Math.hypot(re, im)) / x.length;
}
const peak = (x: Float32Array): number => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

describe("oscillator source", () => {
  const one = patch(false), two = patch(true);

  it("morphs sine, triangle, saw, square", () => {
    // SHAPE at the centre is plain on every wave but the saw, which is plain fully left.
    const harmonics = (wave: number): number[] => {
      const x = render(one, codes({ 19: wave, 20: wave === 84 ? 0 : 50 }));
      return [1, 2, 3].map((h) => level(x, 440 * h));
    };
    const [sine, tri, saw, square] = [0, 42, 84, 126].map(harmonics) as [number[], number[], number[], number[]];
    expect(sine[0]).toBeCloseTo(1, 2);
    expect(sine[2]).toBeLessThan(0.001);
    expect(tri[2]).toBeCloseTo(8 / (9 * Math.PI ** 2), 2);
    expect(saw[1]).toBeCloseTo(1 / Math.PI, 2);
    expect(square[1]).toBeLessThan(0.01);
    expect(square[2]).toBeCloseTo(4 / (3 * Math.PI), 2);
  });

  it("folds the sine, thickens the saw and narrows the pulse with SHAPE", () => {
    expect(level(render(one, codes({ 20: 100 })), 1320)).toBeGreaterThan(0.1);
    // A supersaw: energy beside the fundamental, which a plain saw does not have.
    const beside = (shape: number): number => level(render(one, codes({ 19: 84, 20: shape }), {}, 2), 440 * (1 + 6 * 0.0183));
    expect(beside(100)).toBeGreaterThan(10 * beside(0));
    const high = render(one, codes({ 19: 126, 20: 100 })).filter((v) => v > 0).length / (SR / 2);
    expect(high).toBeCloseTo(0.97, 1);
  });

  it("tunes with TUNE, FINE and the envelope", () => {
    expect(level(render(one, codes({ 17: 12 })), 880)).toBeGreaterThan(0.99);
    expect(level(render(one, codes({ 18: -64 })), 440 * 2 ** (-0.5 / 12))).toBeGreaterThan(0.99);
    expect(level(render(one, codes({ 22: 32 }), { env: 1 }), 880)).toBeGreaterThan(0.99);
  });

  it("puts OSC 2 at its ratio and follows the paraphonic note", () => {
    expect([0, -1, -40, 1, 63].map(osc2Ratio)).toEqual([1, 0.5, 0.25, 2, 31]);
    const x = render(two, codes({ 27: 1, 31: 64 }));
    expect(level(x, 440)).toBeGreaterThan(0.4);
    expect(level(x, 880)).toBeGreaterThan(0.4);
    expect(level(render(two, codes({ 31: 127 }), { pitch2: 76 }), 440 * 2 ** (7 / 12))).toBeGreaterThan(0.9);
  });

  it("makes sidebands with FM either way, ring, sync and the bitwise zones", () => {
    const base = { 27: 1, 31: 0 };
    expect(level(render(two, codes(base)), 1320)).toBeLessThan(0.001);
    expect(level(render(two, codes({ ...base, 33: 70 })), 1320)).toBeGreaterThan(0.1);
    expect(level(render(two, codes({ ...base, 31: 127, 33: 58 })), 1320)).toBeGreaterThan(0.1);
    // Ring of f and 2f gives f and 3f.
    expect(level(render(two, codes({ ...base, 34: 127 })), 1320)).toBeCloseTo(0.5, 1);
    const plain = render(two, codes({ 27: 1, 31: 40 }));
    for (let zone = 1; zone < 7; zone++) {
      const x = render(two, codes({ 27: 1, 31: 40, 32: Math.ceil((128 * zone + 100) / 7) }));
      expect(x.every(Number.isFinite)).toBe(true);
      expect(peak(x)).toBeLessThan(3);
      expect(x).not.toEqual(plain);
    }
  });

  it("reads an old patch's FM amount on the centred knob", () => {
    expect([0, 127].map(legacyFmCode)).toEqual([64, 95]);
    const old: OwnPatch = { ...two, oscMod: { state: "absent", depths: [] } };
    expect(render(old, codes({ 27: 1, 31: 0, 33: 0 }))).toEqual(render(two, codes({ 27: 1, 31: 0, 33: 64 })));
  });

  it("adds the sub an octave down and the noise with one oscillator", () => {
    const sub: OwnPatch = { ...one, oneOsc: { state: "ok", values: [0, 0, -64, 0, 63, 0] } };
    expect(level(render(sub, codes()), 220)).toBeGreaterThan(0.9);
    expect(level(render(one, codes()), 220)).toBeLessThan(0.001);
    const noisy: OwnPatch = { ...one, oneOsc: { state: "ok", values: [0, 0, 63, 0, -64, 0] } };
    expect(peak(render(noisy, codes()))).toBeGreaterThan(1.5);
  });
});
