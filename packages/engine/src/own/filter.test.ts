import { describe, expect, it } from "vitest";
import { TrackFilter, filterSetting } from "./filter.ts";
import type { FilterMode } from "./filter.ts";
import { Effect } from "./fx.ts";
import { cutoffHz } from "./params.ts";

const SR = 48_000;

/** The gain at `hz` of the filter at a cutoff-table index. */
function gain(mode: FilterMode, index: number, res: number, hz: number): number {
  const f = new TrackFilter();
  f.set({ mode, index }, res, SR);
  const buf = new Float32Array(32);
  let at = 0, peak = 0;
  for (let b = 0; b < 600; b++) {
    for (let i = 0; i < 32; i++) buf[i] = 0.05 * Math.sin((2 * Math.PI * hz * at++) / SR);
    f.process(buf, 32);
    if (b > 300) for (const v of buf) peak = Math.max(peak, Math.abs(v));
  }
  return peak / 0.05;
}

describe("track filter", () => {
  it("passes, stops and resonates as its type says", () => {
    const fc = cutoffHz(32);
    expect(gain("low", 32, 0, fc / 16)).toBeCloseTo(1, 1);
    expect(gain("low", 32, 0, fc * 16)).toBeLessThan(0.02);
    expect(gain("high", 32, 0, fc * 16)).toBeGreaterThan(0.9);
    expect(gain("high", 32, 0, fc / 16)).toBeLessThan(0.02);
    // Damping 0.1 at full resonance: a gain of about 10 at the cutoff.
    expect(gain("low", 32, 127, fc)).toBeGreaterThan(8);
    expect(gain("low24", 32, 0, fc * 4)).toBeLessThan(gain("low", 32, 0, fc * 4) / 4);
    expect(gain("notch", 32, 0, fc)).toBeLessThan(0.1);
  });

  it("takes the DJ knob's side as low-pass or high-pass, and the centre as off", () => {
    const s = { mode: "off" as FilterMode, index: 0 };
    expect(filterSetting(s, 0, -30, 0, 0, 0, 0, 60).mode).toBe("low");
    expect(filterSetting(s, 0, 30, 0, 0, 0, 0, 60).mode).toBe("high");
    expect(filterSetting(s, 0, 0, 0, 0, 0, 0, 60).mode).toBe("off");
  });
});

describe("chorus", () => {
  it("starts at the short end of its delay", () => {
    // Code 13 zone 6 at position 0: the slowest rate, so the delay stays where it starts.
    const fx = new Effect(SR), buf = new Float32Array(512);
    buf[0] = 1;
    fx.process(buf, buf.length, 127, 110);
    const echo = buf.findIndex((v, i) => i > 0 && Math.abs(v) > 0.05);
    // 512 samples x (0x466666 - 0x2CCCCC) / 0x800000 = 102.
    expect(echo).toBeGreaterThanOrEqual(101);
    expect(echo).toBeLessThanOrEqual(104);
  });
});
