// The preview's Master FX routines against the release candidate's DSP code run in emulation
// (tools/masterfx-golden/render.py writes the references; they are firmware-derived and stay out of
// the repository, so this is skipped without them).
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AutoFilter, Digitise, Gater, Phaser, type Frame } from "./dsp.ts";
import { Glitch } from "./glitch.ts";
import * as P from "./params.ts";

const FILE = join(homedir(), "Circuit Desk", "Firmware-derived", "masterfx-golden", "golden.json");
interface Golden {
  effects: { name: string; knobs: Record<string, number>; coeffs: Record<string, number>; out: number[] }[];
  glitch: { name: string; knobs: number[]; write: number; filled: number; seed: number; out: number[] }[];
}

const q24 = (x: number): number => Math.round(x * 8388608) / 8388608;
const signal = (i: number): Frame => [
  q24(0.4 * Math.sin((2 * Math.PI * 220 * i) / 48000) + 0.2 * Math.sin((2 * Math.PI * 3100 * i) / 48000)),
  q24(0.5 * Math.sin((2 * Math.PI * 523 * i) / 48000)),
];
const worst = (a: readonly number[], b: readonly number[]): number => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i]!)), 0);

describe.skipIf(!existsSync(FILE))("Master FX against the DSP code in emulation", () => {
  const golden = (): Golden => JSON.parse(readFileSync(FILE, "utf8")) as Golden;

  it("maps the knobs to the same coefficients", () => {
    for (const { knobs: k, coeffs: c } of golden().effects) {
      const mine: Record<string, number> = {};
      if (k["depth"] !== undefined) Object.assign(mine, { floor: P.gaterFloor(k["depth"]), smooth: P.gaterSmooth(k["smooth"]!) });
      if (k["rate"] !== undefined) {
        mine["hold"] = P.digitiseHold(k["rate"]);
        mine["mask"] = (0xffffff << P.digitiseShift(k["bits"]!)) & 0xffffff;
      }
      if (k["feedback"] !== undefined) Object.assign(mine, { feedback: P.phaserFeedback(k["feedback"]), mix: P.phaserMix(k["mix"]!) });
      if (k["index"] !== undefined) Object.assign(mine, { a: P.phaserCoeff(k["index"]), freq: P.filterFreq(k["index"]) });
      if (k["q"] !== undefined) mine["q"] = P.filterQ(k["q"]);
      for (const [name, v] of Object.entries(mine)) expect(Math.abs(v - c[name]!), name).toBeLessThan(3e-7);
    }
  });

  it("renders each effect within 24-bit rounding of the DSP", () => {
    for (const { name, knobs: k, out } of golden().effects) {
      const digitise = new Digitise(), phaser = new Phaser(), filter = new AutoFilter(), gater = new Gater();
      const mine: number[] = [];
      for (let i = 0; i < out.length / 2; i++) {
        const f = signal(i), block = Math.floor(i / 32);
        if (k["rate"] !== undefined) digitise.process(f, P.digitiseHold(k["rate"]), P.digitiseShift(k["bits"]!));
        if (k["feedback"] !== undefined) phaser.process(f, P.phaserCoeff(k["index"]!), P.phaserFeedback(k["feedback"]), P.phaserMix(k["mix"]!));
        if (k["q"] !== undefined) filter.process(f, P.filterFreq(k["index"]!), P.filterQ(k["q"]), name === "highpass");
        if (k["depth"] !== undefined) gater.process(f, block >= 8 && block < 16 ? P.gaterFloor(k["depth"]) : 1 - 2 ** -23, P.gaterSmooth(k["smooth"]!));
        mine.push(f[0], f[1]);
      }
      expect(worst(mine, out), name).toBeLessThan(2e-4);
    }
  });

  it("plays the Glitch's tape head as core 1 does", () => {
    for (const g of golden().glitch) {
      const glitch = new Glitch();
      for (let i = 0; i < g.filled; i++) {
        glitch.left[i] = q24(0.5 * Math.sin((2 * Math.PI * 330 * i) / 48000));
        glitch.right[i] = q24(((i % 997) / 997) * 0.5);
      }
      glitch.seed = g.seed;
      glitch.set(g.knobs[0]!, g.knobs[1]!, g.knobs[2]!, g.knobs[3]!);
      // The reference's write pointer is the end of its block.
      glitch.write = g.write - 32;
      const mine: number[] = [];
      /** Frames left out: after a segment ends, the DSP's size-table lookup takes over its output pointer
       * for the rest of the block (tools/granular_dsp.py gl_newseg), so the reference holds nothing there. */
      const skip = new Set<number>();
      let ends = 0;
      for (let i = 0; i < g.out.length / 2; i++) {
        // The reference's ring is not written while it runs: feed back what is already there.
        const f: Frame = [glitch.left[glitch.write]!, glitch.right[glitch.write]!];
        glitch.process(f, true);
        mine.push(f[0], f[1]);
        // The press's own first segment is made before the output pointer is set.
        if (glitch.segments !== ends && i > 0) for (let j = i + 1; j % 32 !== 0; j++) skip.add(j);
        ends = glitch.segments;
      }
      let different = 0;
      for (let i = 0; i < mine.length; i++) if (!skip.has(i >> 1) && Math.abs(mine[i]! - g.out[i]!) > 2e-3) different++;
      expect(skip.size, g.name).toBeLessThan(g.out.length / 20);
      expect(different / mine.length, g.name).toBeLessThan(0.002);
    }
  });
});
