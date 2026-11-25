import { describe, expect, it } from "vitest";
import { initOwnPatchBytes, parseOwnPatch } from "@circuit-desk/patch";
import type { SourceFrame } from "./types.ts";
import { VADRUM_SOURCE, drumDecayTau, drumEnvStart, drumNoiseLevel } from "./vadrum.ts";

describe("VA-drum source", () => {
  it("reads its knobs as VOICES.md describes", () => {
    expect(drumNoiseLevel(-64)).toBe(0);
    expect(drumNoiseLevel(63)).toBeCloseTo(0.99, 2);
    expect(drumDecayTau(0)).toBeCloseTo(0.02, 5);
    expect(drumEnvStart(1, 64)).toBe(1);
    expect(drumEnvStart(3, 64)).toBe(0.5);
  });

  it("follows the voice envelope and finishes when it has died", () => {
    const patch = parseOwnPatch(initOwnPatchBytes())!;
    const s = VADRUM_SOURCE.create({ sampleRate: 48_000, bpm: 120, patch, fm8: null, assets: {} });
    const codes = new Float64Array(34);
    codes[10] = -64;
    codes[19] = 50;
    const f: SourceFrame = { pitch: 60, codes, env: 1, lfo: 0, gate: false };
    const block = (): number => {
      const out = new Float32Array(32);
      s.render(out, 0, 32, f);
      return out.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    };
    expect(block()).toBe(0);
    s.start({ note: 60, velocity: 100, retrigger: true, unison: 0 });
    for (let i = 0; i < 20; i++) block();
    expect(block()).toBeGreaterThan(0.3);
    expect(s.finished).toBe(false);
    f.env = 0;
    block();
    expect(block()).toBe(0);
    expect(s.finished).toBe(true);
  });
});
