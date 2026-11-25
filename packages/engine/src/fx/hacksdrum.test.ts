import { describe, expect, it } from "vitest";
import { NEUTRAL_DRUM_FX, blankProject, openProject, readSound, type DrumFx, type SoundSettings } from "@circuit-desk/ncs";
import { attackSeconds, distort, drumRegion, envelopeAt, HacksDrumChain, lfoTriangle, needsDrumChain } from "./hacksdrum.ts";
import { ProjectMixer } from "./mixer.ts";

const SR = 48_000;
const fx = (o: Partial<DrumFx>): DrumFx => ({ ...NEUTRAL_DRUM_FX, ...o });
const clock = { bpm: 120, origin: 0 };

function run(chain: HacksDrumChain, hz: number, seconds: number, eq = 64): number {
  chain.trigger(0);
  let energy = 0;
  const n = Math.round(seconds * SR);
  for (let i = 0; i < n; i++) energy += chain.process(0.25 * Math.sin((2 * Math.PI * hz * i) / SR), i / SR, 0, eq) ** 2;
  return Math.sqrt(energy / n);
}

describe("CIRCUIT-HACKS drum chain", () => {
  it("uses the builder's envelope, attack and trim", () => {
    expect(envelopeAt(0, 0)).toBe(1);
    expect(envelopeAt(0, 0.04)).toBeCloseTo(Math.exp(-1));
    expect(envelopeAt(-64, 0.125)).toBeCloseTo(0.5);
    expect(attackSeconds(127)).toBe(1);
    expect(drumRegion(fx({ start: 32, cut: 64 }), 0)).toEqual({ start: 0.25, end: 0.5 });
    // The scan reaches |lfo| / 64 of the sample further and never passes the cut.
    expect(drumRegion(fx({ lfo: -64 }), 0).start).toBeCloseTo(0.5);
    expect(drumRegion(fx({ lfo: -64, cut: 100 }), -1).start).toBeCloseTo(20 / 128);
  });

  it("restarts a free LFO with the hit and keeps a synced one on the transport", () => {
    expect(lfoTriangle(fx({ lfo: 10 }), 3, 3, clock)).toBeCloseTo(0);
    // Division 0 is 1/16 triplet: 4 of 24 ticks a quarter note.
    expect(lfoTriangle(fx({ lfo: 10, lfoSpeed: -1 }), 4 * (0.5 / 6), 99, clock)).toBeCloseTo(1);
  });

  it("filters, shapes and fades as set", () => {
    const low = (eq: number, hz: number): number => run(new HacksDrumChain(SR, fx({ filter: "dj" }), clock), hz, 0.2, eq);
    expect(low(20, 6000)).toBeLessThan(low(20, 100) / 10);
    expect(low(110, 100)).toBeLessThan(low(110, 6000) / 10);
    expect(distort(0.5, 1, "hard")).toBe(1);
    expect(distort(0.5, 0.25, "fold")).toBeCloseTo(0.5);
    expect(distort(0.5, 0, "soft")).toBeCloseTo(0.6875);
    const faded = new HacksDrumChain(SR, fx({ attack: 127 }), clock);
    expect(run(faded, 440, 0.05)).toBeLessThan(0.01);
    for (const mode of ["bandpass", "notch", "comb"] as const) {
      const out = run(new HacksDrumChain(SR, fx({ filter: mode, resonance: 127, envCutoff: 63, ringAmount: 127, bitcrush: 15 }), clock), 440, 0.2);
      expect(Number.isFinite(out)).toBe(true);
    }
  });

  it("leaves the pitch envelope and trim to the sampler", () => {
    expect(needsDrumChain(fx({ pitchEnv: 20, start: 10, lfo: -5 }))).toBe(false);
    expect(needsDrumChain(fx({ bitcrush: 1 }))).toBe(true);
  });
});

describe("mixer with CIRCUIT-HACKS settings", () => {
  const base = (): SoundSettings => {
    const s = readSound(openProject(blankProject()));
    s.sidechains[0] = { source: 0, attack: 0, hold: 64, decay: 64, depth: 127 };
    return s;
  };
  /** The mix of a constant 1 on strip `track` after `event`. */
  const mix = (s: SoundSettings, track: number, event: (m: ProjectMixer) => void): number => {
    const m = new ProjectMixer(SR);
    m.set(s, 120);
    event(m);
    const one = new Float32Array(2048).fill(0.5), l = new Float32Array(2048), r = new Float32Array(2048);
    const inputs = Array.from({ length: 8 }, (_, t) => (t === track ? [one, one] : []));
    m.process(inputs, l, r, 0, 2048);
    return Math.abs(l[2047]!);
  };

  it("ducks from a note track's notes instead of the drum", () => {
    const s = base();
    const open = mix(s, 0, () => {});
    expect(mix(s, 0, (m) => m.trigger(0, 0))).toBeLessThan(open / 2);
    expect(mix(s, 0, (m) => m.noteTrigger(0, 2))).toBeCloseTo(open);
    s.hacks = { drums: [null, null, null, null], sidechainSources: [2, null, null, null] };
    expect(mix(s, 0, (m) => m.noteTrigger(0, 2))).toBeLessThan(open / 2);
    expect(mix(s, 0, (m) => m.trigger(0, 0))).toBeCloseTo(open);
  });

  it("runs a drum's chain only when the settings carry one", () => {
    const s = base();
    const stock = mix(s, 4, () => {});
    s.hacks = { drums: [fx({ filter: "bandpass" }), null, null, null], sidechainSources: [null, null, null, null] };
    expect(mix(s, 4, (m) => m.trigger(0, 0))).toBeLessThan(stock / 10);
  });
});
