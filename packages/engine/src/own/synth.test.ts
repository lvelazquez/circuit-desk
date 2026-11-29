import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { OWN_BLOCKS, OWN_MATRIX_DESTINATIONS, initOwnPatchBytes, sealOwnBlock, sealOwnPatch } from "@circuit-desk/patch";
import { OSC_SOURCE } from "./osc.ts";
import { chordLevel, glideTau, zonePosition, zoneType } from "./params.ts";
import { OwnSynth } from "./synth.ts";
import type { Source, SourceRegistry, SourceSpec } from "./types.ts";
import { VADRUM_SOURCE } from "./vadrum.ts";

const SR = 48_000;
const REGISTRY: SourceRegistry = { osc: OSC_SOURCE, "va-drum": VADRUM_SOURCE };

interface Options {
  /** Codes by number. */
  codes?: Record<number, number>;
  flags?: number;
  /** Voice mode, glide, detune; omitted = no block (poly). */
  voice?: [number, number, number];
  /** [source slot, destination code, amount step]. */
  matrix?: [number, number, number][];
}

/** A sealed record: the init patch (a sine here), instant attack and a 2 ms release. */
function patchBytes(o: Options = {}): Uint8Array {
  const pad = initOwnPatchBytes();
  if (o.flags !== undefined) pad[4] = o.flags;
  for (const [code, v] of Object.entries(o.codes ?? {})) pad[5 + Number(code)] = v & 0xff;
  if (o.voice) pad.set([0xb6, 0x50 + o.voice[0], o.voice[1], o.voice[2]], OWN_BLOCKS.voice.at);
  if (o.matrix) {
    const at = OWN_BLOCKS.matrix.at;
    pad.fill(0, at, at + OWN_BLOCKS.matrix.len);
    pad.set([0x4d, 0x58, 1], at);
    for (const [slot, code, step] of o.matrix) {
      const position = OWN_MATRIX_DESTINATIONS.indexOf(code) * 16 + step + 1;
      pad[at + 3 + 2 * slot] = position & 0xff;
      pad[at + 4 + 2 * slot] = position >> 8;
    }
    pad.set([24, 16, 16, 0], at + 19);
    sealOwnBlock(pad, "matrix");
  }
  sealOwnPatch(pad);
  return pad;
}

function synth(o: Options = {}, registry: SourceRegistry = REGISTRY): OwnSynth {
  const s = new OwnSynth(SR, registry);
  s.setup({ pad: patchBytes(o), bpm: 120 });
  return s;
}

function render(s: OwnSynth, seconds: number): { l: Float32Array; r: Float32Array } {
  const n = Math.round(seconds * SR);
  const l = new Float32Array(n), r = new Float32Array(n);
  for (let at = 0; at < n; at += 128) s.process(l.subarray(at, at + 128), r.subarray(at, at + 128), at);
  return { l, r };
}

const sec = (t: number): number => Math.round(t * SR);
const hz = (note: number): number => 440 * 2 ** ((note - 69) / 12);
/** Frequency from the interpolated rising zero crossings. */
function frequency(x: Float32Array, from: number, to: number): number {
  const at: number[] = [];
  for (let i = sec(from) + 1; i < sec(to); i++) {
    const a = x[i - 1]!, b = x[i]!;
    if (a < 0 && b >= 0) at.push(i - 1 + a / (a - b));
  }
  return at.length < 2 ? 0 : ((at.length - 1) * SR) / (at[at.length - 1]! - at[0]!);
}
function peak(x: Float32Array, from: number, to: number): number {
  let p = 0;
  for (let i = sec(from); i < sec(to); i++) p = Math.max(p, Math.abs(x[i]!));
  return p;
}
function rms(x: Float32Array, from: number, to: number): number {
  let s = 0;
  for (let i = sec(from); i < sec(to); i++) s += x[i]! ** 2;
  return Math.sqrt(s / (sec(to) - sec(from)));
}
/** Amplitude of one frequency in a stretch. */
function level(x: Float32Array, f: number, from: number, to: number): number {
  let re = 0, im = 0;
  for (let i = sec(from); i < sec(to); i++) {
    const w = (2 * Math.PI * f * i) / SR;
    re += x[i]! * Math.cos(w);
    im += x[i]! * Math.sin(w);
  }
  return (2 * Math.hypot(re, im)) / (sec(to) - sec(from));
}
const clean = (x: Float32Array): boolean => x.every((v) => Number.isFinite(v) && Math.abs(v) <= 1);

describe("OwnSynth", () => {
  it("plays a note in tune, in both channels, and the release ends in silence", () => {
    const s = synth();
    s.noteOn(0, 69, 127);
    s.noteOff(sec(0.5), 69);
    const { l, r } = render(s, 1);
    expect(frequency(l, 0.1, 0.45)).toBeCloseTo(440, 0);
    // Half scale x ENVA 63/64 x sustain 127/128 x velocity 127/128.
    expect(peak(l, 0.1, 0.45)).toBeGreaterThan(0.46);
    expect(peak(l, 0.1, 0.45)).toBeLessThan(0.5);
    expect(r).toEqual(l);
    expect(peak(l, 0.55, 1)).toBe(0);
    expect(clean(l)).toBe(true);
  });

  it("starts a note on its frame, to the sample", () => {
    const s = synth();
    s.noteOn(1001, 69, 100);
    const { l } = render(s, 0.1);
    expect(l.findIndex((v) => v !== 0)).toBe(1001);
  });

  it("renders silence for an engine without a source, an off patch and a bad sum", () => {
    const bad = patchBytes();
    bad[40] = (bad[40]! + 1) & 0xff;
    for (const pad of [patchBytes({ flags: 0 }), patchBytes({ flags: 1 }), patchBytes({ flags: 5 }), bad]) {
      const s = new OwnSynth(SR, REGISTRY);
      s.setup({ pad, bpm: 120 });
      s.noteOn(0, 60, 100);
      const l = new Float32Array(256).fill(1), r = new Float32Array(256).fill(1);
      s.process(l, r, 0);
      expect(l.every((v) => v === 0) && r.every((v) => v === 0)).toBe(true);
    }
  });

  it("goes back to the held note in the one-voice modes, and keeps it in unison", () => {
    for (const [mode, expected] of [[0, 57], [1, 57], [4, 69]] as const) {
      const s = synth({ voice: [mode, 0, 0] });
      s.noteOn(0, 57, 100);
      s.noteOn(sec(0.2), 69, 100);
      s.noteOff(sec(0.4), 69);
      const { l } = render(s, 0.7);
      expect(Math.abs(frequency(l, 0.25, 0.39) - 440)).toBeLessThan(3);
      expect(Math.abs(frequency(l, 0.45, 0.69) - hz(expected))).toBeLessThan(3);
    }
  });

  it("retriggers the envelope in retrigger mode but not in legato", () => {
    // A slow attack makes a retrigger audible as a drop in level.
    const levelAfter = (mode: number): number => {
      const s = synth({ voice: [mode, 0, 0], codes: { 5: 127 } });
      s.noteOn(0, 69, 100);
      s.noteOn(sec(0.4), 72, 100);
      return rms(render(s, 0.45).l, 0.402, 0.42);
    };
    expect(levelAfter(1)).toBeGreaterThan(3 * levelAfter(0));
  });

  it("slides only between held notes in glide mode, and from silence in always-glide", () => {
    const run = (mode: number, overlap: boolean): number => {
      const s = synth({ voice: [mode, 100, 0] });
      s.noteOn(0, 57, 100);
      if (!overlap) s.noteOff(sec(0.1), 57);
      s.noteOn(sec(0.3), 69, 100);
      return frequency(render(s, 0.4).l, 0.3, 0.36);
    };
    expect(glideTau(100)).toBeGreaterThan(0.3);
    expect(run(2, true)).toBeLessThan(300);
    expect(Math.abs(run(2, false) - 440)).toBeLessThan(5);
    expect(Math.abs(run(6, false) - 440)).toBeLessThan(5);
    expect(run(7, false)).toBeLessThan(300);
  });

  it("sounds a chord in poly at the chord level, and steals the oldest voice", () => {
    const s = synth();
    const notes = [48, 55, 64, 70];
    notes.forEach((n, i) => s.noteOn(i, n, 127));
    s.noteOn(sec(0.5), 77, 127);
    const { l } = render(s, 1);
    const one = level(l, hz(48), 0.1, 0.45);
    for (const n of notes) expect(level(l, hz(n), 0.1, 0.45)).toBeCloseTo(one, 2);
    expect(one / (0.5 * (63 / 64) * (127 / 128) ** 3 * chordLevel(4))).toBeCloseTo(1, 1);
    expect(level(l, hz(48), 0.6, 0.95)).toBeLessThan(0.01);
    expect(level(l, hz(55), 0.6, 0.95)).toBeGreaterThan(0.1);
    expect(level(l, hz(77), 0.6, 0.95)).toBeGreaterThan(0.1);
    expect(clean(l)).toBe(true);
  });

  it("turns a poly voice off when others are held, and lets the last one ring", () => {
    const s = synth({ codes: { 8: 100 } });
    s.noteOn(0, 57, 100);
    s.noteOn(0, 64, 100);
    s.noteOff(sec(0.2), 57);
    s.noteOff(sec(0.4), 64);
    const { l } = render(s, 0.6);
    expect(level(l, hz(57), 0.25, 0.39)).toBeLessThan(0.01);
    expect(rms(l, 0.45, 0.55)).toBeGreaterThan(0.01);
  });

  it("detunes a unison", () => {
    const s = synth({ voice: [4, 0, 127] });
    s.noteOn(0, 69, 127);
    const { l } = render(s, 3);
    // Four sines spread over +-50 cents beat against each other.
    const windows = Array.from({ length: 100 }, (_, i) => rms(l, 0.1 + i * 0.02, 0.12 + i * 0.02));
    expect(Math.max(...windows)).toBeGreaterThan(1.5 * Math.min(...windows));
    expect(clean(l)).toBe(true);
  });

  it("gives two held notes to the two oscillators in a mono mode", () => {
    const s = synth({ flags: 0x13, voice: [1, 0, 0], codes: { 31: 64, 33: 0 } });
    s.noteOn(0, 57, 100);
    s.noteOn(sec(0.1), 64, 100);
    const { l } = render(s, 0.6);
    expect(level(l, hz(57), 0.2, 0.55)).toBeGreaterThan(0.05);
    expect(level(l, hz(64), 0.2, 0.55)).toBeGreaterThan(0.05);
  });

  it("closes the filter with the cutoff knob and stays bounded in every type", () => {
    const high = (codes: Record<number, number>): number => {
      const s = synth({ codes: { 19: 84, ...codes } });
      s.noteOn(0, 45, 127);
      return level(render(s, 0.5).l, hz(45) * 20, 0.1, 0.5);
    };
    expect(high({ 1: -50 })).toBeLessThan(high({}) / 5);
    // Code 16 is seven zones over 0..127.
    for (let type = 0; type < 7; type++) {
      const code = Math.ceil((128 * type + 64) / 7);
      expect(zoneType(code)).toBe(type);
      const s = synth({ codes: { 19: 84, 1: -20, 2: 127, 16: code } });
      s.noteOn(0, 45, 127);
      expect(clean(render(s, 0.3).l)).toBe(true);
    }
    expect(zonePosition(0)).toBe(0);
  });

  it("stays finite and bounded with every effect, both chain orders, resonance and full gain", () => {
    for (let type = 0; type < 7; type++) {
      for (const flags of [3, 0x23]) {
        const s = synth({ flags, codes: { 1: 20, 2: 127, 9: 127, 10: 127, 13: Math.ceil((128 * type + 100) / 7), 19: 126 } });
        for (const n of [36, 48, 60, 72]) s.noteOn(0, n, 127);
        const { l } = render(s, 0.3);
        expect(clean(l)).toBe(true);
        expect(rms(l, 0.1, 0.3)).toBeGreaterThan(0.001);
      }
    }
  });

  it("follows automation at its frame", () => {
    const s = synth();
    s.noteOn(0, 57, 100);
    s.setCode(sec(0.3), 17, 12);
    const { l } = render(s, 0.6);
    expect(frequency(l, 0.05, 0.29)).toBeCloseTo(220, 0);
    expect(frequency(l, 0.31, 0.6)).toBeCloseTo(440, 0);
  });

  it("applies the matrix: velocity to TUNE, and a drum hit", () => {
    // TUNE spans 127: half velocity at amount 16/16 is +63 x 127 x 16 / 2048 = +62 semitones.
    const s = synth({ matrix: [[0, 17, 15]] });
    s.noteOn(0, 33, 63);
    expect(Math.abs(frequency(render(s, 0.2).l, 0.05, 0.2) - hz(33 + 62))).toBeLessThan(10);
    const d = synth({ matrix: [[5, 17, 4]] });
    d.noteOn(0, 57, 100);
    d.drumHit(sec(0.2), 0);
    const { l } = render(d, 0.3);
    expect(frequency(l, 0.05, 0.19)).toBeCloseTo(220, 0);
    expect(frequency(l, 0.2, 0.23)).toBeGreaterThan(400);
  });

  it("takes envelope and LFO -> level as signed sends: 64 is all of it, below zero inverts", () => {
    const held = (codes: Record<number, number>): number => {
      const s = synth({ codes });
      s.noteOn(0, 69, 127);
      return peak(render(s, 0.3).l, 0.1, 0.3);
    };
    // The VCA's own gain at unity against the envelope's share at +32: half.
    expect(held({ 15: 32 }) / held({ 10: 64, 15: 0 })).toBeCloseTo(0.5, 1);
    // A negative send takes away from the gain knob, and closes the VCA at most.
    expect(held({ 10: 64, 15: -32 }) / held({ 10: 64, 15: 0 })).toBeCloseTo(0.5, 1);
    expect(held({ 15: -64 })).toBe(0);
  });

  it("modulates the level with the LFO", () => {
    const s = synth({ codes: { 12: 63, 11: 63 } });
    s.noteOn(0, 69, 100);
    const { l } = render(s, 0.5);
    const windows = Array.from({ length: 40 }, (_, i) => rms(l, 0.05 + i * 0.01, 0.06 + i * 0.01));
    expect(Math.min(...windows)).toBeLessThan(0.2 * Math.max(...windows));
  });

  it("silence() stops even a drone", () => {
    const s = synth({ codes: { 10: 64 } });
    s.noteOn(0, 69, 100);
    s.noteOff(sec(0.05), 69);
    s.silence(sec(0.2));
    const { l } = render(s, 0.3);
    // VCA GAIN above 0 holds the voice past its release, as the device's VCA does.
    expect(peak(l, 0.1, 0.19)).toBeGreaterThan(0.1);
    expect(peak(l, 0.21, 0.3)).toBe(0);
  });

  it("keeps stereo from a stereo source and puts the velocity on its level", () => {
    const stereo: SourceSpec = {
      polyVoices: 4, unisonVoices: 1, monoOnly: false, ownAmp: true, glides: false,
      create: (): Source => ({
        finished: false,
        start() {}, release() {}, reset() {},
        render() { throw new Error("renderStereo must be used"); },
        renderStereo(left, right, at, n) {
          for (let i = at; i < at + n; i++) { left[i]! += 0.8; right[i]! -= 0.4; }
        },
      }),
    };
    const run = (velocity: number): { l: Float32Array; r: Float32Array } => {
      const s = synth({}, { osc: stereo });
      s.noteOn(0, 60, velocity);
      return render(s, 0.05);
    };
    const loud = run(127), soft = run(32);
    expect(loud.l[sec(0.04)]!).toBeGreaterThan(0);
    expect(loud.r[sec(0.04)]!).toBeCloseTo(-loud.l[sec(0.04)]! / 2, 5);
    expect(soft.l[sec(0.04)]!).toBeLessThan(0.5 * loud.l[sec(0.04)]!);
  });
});

describe("VA-drum in the synth", () => {
  const drum = (codes: Record<number, number>): OwnSynth => synth({ flags: 7, codes: { 6: 40, 11: -64, ...codes } });

  it("is a one-shot: the note-off does nothing and the decay ends it", () => {
    const a = drum({}), b = drum({});
    a.noteOn(0, 48, 127);
    b.noteOn(0, 48, 127);
    b.noteOff(sec(0.01), 48);
    const x = render(a, 2).l, y = render(b, 2).l;
    expect(y).toEqual(x);
    expect(rms(x, 0.02, 0.1)).toBeGreaterThan(0.02);
    expect(peak(x, 1.5, 2)).toBe(0);
  });

  it("drops its pitch with the pitch envelope", () => {
    const s = drum({ 6: 100, 7: 20, 22: 63 });
    s.noteOn(0, 45, 127);
    const { l } = render(s, 0.5);
    expect(frequency(l, 0, 0.03)).toBeGreaterThan(1.8 * frequency(l, 0.2, 0.4));
    expect(Math.abs(frequency(l, 0.2, 0.4) - 110)).toBeLessThan(3);
  });

  it("adds noise with the LFO speed knob, none fully left", () => {
    const roughness = (lrate: number): number => {
      const s = drum({ 11: lrate, 6: 90 });
      s.noteOn(0, 36, 127);
      const { l } = render(s, 0.2);
      let d = 0;
      for (let i = 1; i < l.length; i++) d += Math.abs(l[i]! - l[i - 1]!);
      return d;
    };
    expect(roughness(63)).toBeGreaterThan(10 * roughness(-64));
  });

  it("keeps earlier hits sounding in poly", () => {
    const s = drum({ 6: 100 });
    s.noteOn(0, 45, 127);
    s.noteOff(100, 45);
    s.noteOn(sec(0.1), 57, 127);
    const { l } = render(s, 0.3);
    expect(level(l, 110, 0.12, 0.22)).toBeGreaterThan(0.01);
    expect(level(l, 220, 0.12, 0.22)).toBeGreaterThan(0.01);
  });
});

// The upstream example patches, when that repo is on this machine.
const EXAMPLES = process.env["CIRCUIT_HACKS_PATCHES"] ?? join(import.meta.dirname, "..", "..", "..", "..", "..", "circuit-hacks-rc", "docs", "patches");
describe.skipIf(!existsSync(EXAMPLES))("upstream example patches", () => {
  it("every oscillator and VA-drum patch sounds, stays bounded and falls silent", () => {
    let played = 0;
    for (const file of readdirSync(EXAMPLES).filter((f) => f.endsWith(".ctm"))) {
      const bytes = new Uint8Array(readFileSync(join(EXAMPLES, file)));
      const s = new OwnSynth(SR, REGISTRY);
      s.setup({ pad: bytes.subarray(0, 172), fm8: bytes.subarray(172), bpm: 120 });
      for (const n of [48, 55]) s.noteOn(0, n, 110);
      for (const n of [48, 55]) s.noteOff(sec(0.8), n);
      s.silence(sec(2.5));
      const { l, r } = render(s, 3);
      expect(clean(l) && clean(r), file).toBe(true);
      // FM patches render silence here: their engine is not in this registry.
      if (peak(l, 0, 0.8) === 0) continue;
      played++;
      expect(rms(l, 0, 0.8), file).toBeGreaterThan(0.002);
      expect(rms(l, 2.9, 3), file).toBeLessThan(0.01);
    }
    expect(played).toBeGreaterThanOrEqual(33);
  });
});
