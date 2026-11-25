import { describe, expect, it } from "vitest";
import { PREVIEW_PRESETS, parsePatch, patchProblems, presetPatchBytes } from "@circuit-desk/patch";
import { NovaSynth } from "./synth.ts";

const SR = 48_000;

describe("MIDI 1 / 2 preview presets", () => {
  it.each(PREVIEW_PRESETS.map((p) => [p.name, p.id] as const))("%s is a valid patch that sounds and then stops", (name, id) => {
    const patch = parsePatch(presetPatchBytes(id));
    expect(patch.name).toBe(name);
    expect(patchProblems(patch)).toEqual([]);

    for (const note of [36, 60, 84]) {
      const s = new NovaSynth(SR, patch.values);
      s.schedule({ frame: 0, type: "on", note, velocity: 100 });
      s.schedule({ frame: SR, type: "off", note });
      const out = new Float32Array(SR * 6);
      for (let at = 0; at < out.length; at += 128) s.process(out.subarray(at, at + 128));
      const peak = (from: number, to: number): number => out.subarray(from, to).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      expect(out.every(Number.isFinite)).toBe(true);
      expect(peak(0, SR), `note ${note} level`).toBeGreaterThan(0.02);
      expect(peak(0, SR), `note ${note} headroom`).toBeLessThan(1);
      expect(peak(SR * 5, SR * 6), `note ${note} tail`).toBeLessThan(0.001);
    }
  });
});
