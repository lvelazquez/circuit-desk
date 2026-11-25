import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FM8_PARAMS, fm8RecordBytes, initOwnPatchBytes, OWN_BLOCKS, parseFm8Record, parseOwnPatch, sealOwnBlock, sealOwnPatch } from "@circuit-desk/patch";
import type { Fm8Record, OwnPatch } from "@circuit-desk/patch";
import { convert4, FM4_DEFAULTS, FM_ALGORITHMS, FM_GLB, fmParams, G_ALG, upgradeFm4v1 } from "./fm-data.ts";
import { FM_SOURCE, fmAmp, fmBrightness, fmEnvelopes, fmRatio, fmTick } from "./fm.ts";
import type { Source, SourceFrame } from "./types.ts";

// Golden values come from running the upstream Python model (circuit-hacks-rc tools/fm8.py, MIT,
// (c) 2026 Ghillermo): convert4, algs() with eight more algorithms, ref_tick, ratio_r and amp_of,
// fed by the same generator and parameter order as below.

const SR = 48000;
const sha = (b: Uint8Array): string => createHash("sha1").update(b).digest("hex");

function rng(seed: number): (n: number) => number {
  let s = seed;
  return (n) => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return (s >> 8) % n;
  };
}

const VOICING_EPIANO = [11, 11, 11, 112, 127, 56, 28, 36, 64, 40, 64, 22, 16, 0, 0, 70];
const VOICING_KICK = [11, 11, 11, 11, 127, 40, 0, 115, 64, 64, 64, 64, 64, 20, 0, 40];

function randomParams(r: (n: number) => number): Uint8Array {
  const P = new Uint8Array(FM8_PARAMS);
  for (let k = 0; k < 8; k++) {
    const b = 24 * k;
    for (let i = 0; i < 8; i++) P[b + i] = r(100);
    P[b + 8] = r(100); P[b + 9] = r(100); P[b + 10] = r(100); P[b + 13] = r(8); P[b + 15] = r(8); P[b + 16] = r(100);
    P[b + 17] = r(8) === 0 ? 1 : 0;
    P[b + 18] = r(32); P[b + 19] = r(100); P[b + 20] = r(15);
  }
  for (let i = 0; i < 8; i++) P[192 + i] = r(100);
  P[203] = r(49);
  return P;
}

// ── Patches ──

function patchWith(fm?: { version: number; params: readonly number[] }, codes: Record<number, number> = {}): OwnPatch {
  const pad = initOwnPatchBytes();
  for (const [code, v] of Object.entries(codes)) pad[5 + Number(code)] = v & 0xff;
  sealOwnPatch(pad);
  if (fm) {
    pad.set([0x46, 0x4d, fm.version, 1, ...fm.params], OWN_BLOCKS.fm.at);
    sealOwnBlock(pad, "fm");
  }
  return parseOwnPatch(pad)!;
}

/** An 8-operator record: every operator held at full, silent unless given a level. */
function record(alg: number, levels: Record<number, number>, edit: (P: number[]) => void = () => {}): Fm8Record {
  const P = new Array<number>(FM8_PARAMS).fill(0);
  for (let k = 0; k < 8; k++) {
    const b = 24 * k;
    P.splice(b, 8, 99, 99, 99, 80, 99, 99, 99, 0);
    P[b + 8] = 39; P[b + 16] = levels[k] ?? 0; P[b + 18] = 1; P[b + 20] = 7;
  }
  P.splice(192, 8, 99, 99, 99, 99, 50, 50, 50, 50);
  P[200] = alg; P[203] = 24;
  edit(P);
  return parseFm8Record(fm8RecordBytes(P))!;
}

function voice(patch: OwnPatch, fm8: Fm8Record | null, note = 69, velocity = 100): { v: Source; f: SourceFrame } {
  const v = FM_SOURCE.create({ sampleRate: SR, bpm: 120, patch, fm8, assets: {} });
  v.start({ note, velocity, retrigger: true, unison: 0 });
  const f: SourceFrame = { pitch: note, codes: Float64Array.from(patch.codes), env: 0, lfo: 0, gate: true };
  return { v, f };
}

function render(v: Source, f: SourceFrame, seconds: number): Float32Array {
  const out = new Float32Array(Math.round(seconds * SR));
  for (let at = 0; at < out.length; at += 128) v.render(out, at, Math.min(128, out.length - at), f);
  return out;
}

const peak = (x: Float32Array): number => x.reduce((m, y) => Math.max(m, Math.abs(y)), 0);
/** Amplitude of one frequency (Goertzel). */
function partial(x: Float32Array, hz: number): number {
  let re = 0, im = 0;
  for (let i = 0; i < x.length; i++) {
    re += x[i]! * Math.cos((2 * Math.PI * hz * i) / SR);
    im += x[i]! * Math.sin((2 * Math.PI * hz * i) / SR);
  }
  return (2 * Math.hypot(re, im)) / x.length;
}

describe("FM data against the upstream model", () => {
  it("converts 4-operator parameters byte for byte", () => {
    expect(sha(convert4(FM4_DEFAULTS))).toBe("d75f72040047f95e8f58d3a73c932ae25f7e29ea");
    const r = rng(1), h = createHash("sha1");
    for (let i = 0; i < 2000; i++) h.update(convert4(Array.from({ length: 16 }, () => r(128))));
    expect(h.digest("hex")).toBe("5589fd0546d9864cfa9c98f4bb10b1cff3f5efed");
    // The kick: operator 4 becomes the pitch envelope.
    expect(Array.from(convert4(VOICING_KICK).subarray(192, 200))).toEqual([99, 66, 99, 99, 82, 50, 50, 50]);
  });

  it("has the 56 algorithms", () => {
    expect(FM_ALGORITHMS).toHaveLength(56);
    const rows = FM_ALGORITHMS.map((a) => {
      const car = a.carriers.reduce((m, c) => m | (1 << c), 0);
      const mask = a.mods.reduce((m, [s, d]) => m | (1n << BigInt(8 * d + s)), 0n);
      return [a.n, car, a.feedback?.[0] ?? 255, a.feedback?.[1] ?? 255, a.used, mask].join(",");
    });
    expect(sha(Buffer.from(rows.join(";")))).toBe("3c0377fabaea4a3c264cb1187d46e7bcb77c04ce");
  });

  it("runs the control tick as ref_tick", () => {
    const r = rng(2), h = createHash("sha1"), hr = createHash("sha1");
    const att = new Int32Array(8);
    const words = (values: ArrayLike<number>): Buffer => {
      const b = Buffer.alloc(4 * values.length);
      for (let i = 0; i < values.length; i++) b.writeInt32LE(values[i]!, 4 * i);
      return b;
    };
    for (let n = 0; n < 40; n++) {
      const P = randomParams(r), v = fmEnvelopes();
      const note = r(128), vel = 1 + r(127), dt = 1 + r(3), off = 20 + r(600);
      for (let t = 0; t < 900; t++) {
        const pf = fmTick(P, v, t < off, note, vel, dt, t === 0, att);
        h.update(words([...att, pf]));
        h.update(words(v.e));
      }
      const inc = Math.round(((1 << 24) * 440 * 2 ** ((note - 69) / 12)) / 48000);
      hr.update(words(Array.from({ length: 8 }, (_, k) => fmRatio(P, k, inc))));
    }
    expect(h.digest("hex")).toBe("d46af30563b51d5ec2c8ae7de0026952488dce28");
    expect(hr.digest("hex")).toBe("e86648803e42405764e46463669db173b2aa0749");
    expect([0, 1, 255, 256, 1000, 3168, 6143, 6144].map(fmAmp)).toEqual([8257410, 8235108, 4139856, 4128705, 550746, 1554, 0, 0]);
  });

  it("follows the converted electric piano", () => {
    const P = convert4(VOICING_EPIANO), v = fmEnvelopes(), att = new Int32Array(8), seen: [number, number[], number][] = [];
    for (let t = 0; t <= 600; t++) {
      const pf = fmTick(P, v, t < 300, 60, 100, 1, t === 0, att);
      if ([0, 10, 100, 299, 350, 600].includes(t)) seen.push([t, Array.from(att.subarray(0, 4)), pf]);
    }
    expect(seen).toEqual([
      [0, [0, 690, 1202, 1010], 4096], [10, [0, 704, 1202, 1136], 4096], [100, [0, 822, 1202, 2268], 4096],
      [299, [0, 1083, 1202, -1], 4096], [350, [138, 1150, 1340, -1], 4096], [600, [812, 1478, 2014, -1], 4096],
    ]);
  });

  it("upgrades a version 1 block as the device does", () => {
    const p = upgradeFm4v1([11, 0, 127, 64, 1, 2, 3, 4, 0, 1, 62, 127, 16, 50, 7, 9]);
    expect(p.slice(8, 12)).toEqual([64, 64, 95, 127]);
    expect(p.slice(0, 4)).toEqual([11, 0, 123, 64]);
    expect(p[13]).toBe(80); // floor(sqrt(128 x 50))
    expect(fmParams(patchWith({ version: 2, params: VOICING_EPIANO }), record(3, {}))).toEqual(convert4(VOICING_EPIANO));
    expect(fmParams(patchWith(), null)).toEqual(convert4(FM4_DEFAULTS));
    expect(fmParams(patchWith({ version: 3, params: VOICING_EPIANO }), record(30, {}))[FM_GLB + G_ALG]).toBe(30);
  });
});

describe("FM voice", () => {
  const sine = record(7, { 0: 99 });

  it("plays the note, TUNE, transpose and the operator ratio", () => {
    const at = (patch: OwnPatch, fm8: Fm8Record, hz: number): number => {
      const { v, f } = voice(patch, fm8);
      return partial(render(v, f, 0.5).subarray(4800), hz);
    };
    // One of four carriers at full: a quarter of full level.
    expect(at(patchWith(), sine, 440)).toBeGreaterThan(0.2);
    expect(at(patchWith(), sine, 880)).toBeLessThan(0.01);
    expect(at(patchWith(undefined, { 17: 12 }), sine, 880)).toBeGreaterThan(0.2);
    expect(at(patchWith(), record(7, { 0: 99 }, (P) => { P[203] = 36; }), 877.53)).toBeGreaterThan(0.2); // upstream: 85/4 units a semitone
    expect(at(patchWith(), record(7, { 0: 99 }, (P) => { P[18] = 3; }), 1320)).toBeGreaterThan(0.2);
    // Fixed mode, coarse 3: 125 Hz whatever the note (upstream's 1/8, see fmRatio).
    expect(at(patchWith(), record(7, { 0: 99 }, (P) => { P[17] = 1; P[18] = 3; }), 125)).toBeGreaterThan(0.18);
  });

  it("routes carriers and modulators by the algorithm", () => {
    // Algorithm 53: eight carriers.
    const organ = voice(patchWith(), record(52, { 0: 99, 7: 99 }, (P) => { P[24 * 7 + 18] = 5; }));
    const x = render(organ.v, organ.f, 0.5).subarray(4800);
    expect(partial(x, 440)).toBeGreaterThan(0.1);
    expect(partial(x, 2200)).toBeGreaterThan(0.1);
    // A modulator makes sidebands and is not heard by itself.
    const alone = voice(patchWith(), record(8, { 0: 99 }));
    const pair = voice(patchWith(), record(8, { 0: 99, 1: 80 }, (P) => { P[24 + 18] = 3; }));
    const a = render(alone.v, alone.f, 0.5).subarray(4800), b = render(pair.v, pair.f, 0.5).subarray(4800);
    expect(partial(a, 1760)).toBeLessThan(0.01);
    expect(partial(b, 1760)).toBeGreaterThan(0.05);
    // Operator 8 is outside a 4-operator algorithm.
    const with8 = voice(patchWith(), record(8, { 0: 99, 7: 99 }));
    const without8 = voice(patchWith(), record(8, { 0: 99 }));
    expect(render(with8.v, with8.f, 0.1)).toEqual(render(without8.v, without8.f, 0.1));
  });

  it("renders every algorithm with feedback and noise, finite and bounded", () => {
    for (let alg = 0; alg < 56; alg++) {
      const all = Object.fromEntries(Array.from({ length: 8 }, (_, k) => [k, 99]));
      const { v, f } = voice(patchWith(), record(alg, all, (P) => { P[201] = 127; P[211] = 127; }), 96, 127);
      const x = render(v, f, 0.05);
      expect(x.every(Number.isFinite), `algorithm ${alg}`).toBe(true);
      expect(peak(x), `algorithm ${alg}`).toBeGreaterThan(0.05);
      expect(peak(x), `algorithm ${alg}`).toBeLessThan(2.1);
    }
  });

  it("scales the modulation with SHAPE", () => {
    const codes = new Float64Array(34);
    codes[19] = 0;
    expect(fmBrightness(codes, 0, 0) / 256).toBeCloseTo(0.26, 2);
    codes[19] = 50;
    expect(fmBrightness(codes, 0, 0)).toBe(256);
    codes[19] = 100;
    expect(fmBrightness(codes, 0, 0) / 256).toBeCloseTo(3.67, 2);
    codes[19] = 50;
    codes[22] = 63;
    expect(fmBrightness(codes, 1, 0)).toBeGreaterThan(850);
    const rec = record(8, { 0: 99, 1: 60 }, (P) => { P[24 + 18] = 3; });
    const side = (shape: number): number => {
      const { v, f } = voice(patchWith(undefined, { 20: shape }), rec);
      return partial(render(v, f, 0.3).subarray(4800), 1760);
    };
    expect(side(90)).toBeGreaterThan(2 * side(10));
  });

  it("finishes after the release and not while held", () => {
    const { v, f } = voice(patchWith(), sine);
    render(v, f, 1);
    expect(v.finished).toBe(false);
    v.release();
    const tail = render(v, f, 3);
    expect(v.finished).toBe(true);
    expect(peak(tail)).toBeGreaterThan(0.1);
    expect(peak(render(v, f, 0.1))).toBe(0);
    v.start({ note: 60, velocity: 100, retrigger: false, unison: 0 });
    expect(v.finished).toBe(false);
    v.reset();
    expect(v.finished).toBe(true);
  });

  it("sounds a note released before its first block", () => {
    const { v, f } = voice(patchWith(), sine);
    v.release();
    expect(peak(render(v, f, 0.05))).toBeGreaterThan(0.05);
  });

  it("keeps the envelopes on a legato change", () => {
    const rec = record(7, { 0: 99 }, (P) => { P[0] = 40; });
    const { v, f } = voice(patchWith(), rec);
    render(v, f, 1);
    v.start({ note: 72, velocity: 100, retrigger: false, unison: 0 });
    f.pitch = 72;
    expect(peak(render(v, f, 0.01))).toBeGreaterThan(0.2);
  });

  it("renders six 8-operator voices much faster than real time", () => {
    const all = Object.fromEntries(Array.from({ length: 8 }, (_, k) => [k, 90]));
    const rec = record(50, all, (P) => { P[201] = 60; }); // an 8-operator stack
    const voices = Array.from({ length: 6 }, (_, i) => voice(patchWith(), rec, 48 + 5 * i));
    const out = new Float32Array(128);
    const run = (blocks: number): void => {
      for (let b = 0; b < blocks; b++) for (const { v, f } of voices) v.render(out, 0, 128, f);
    };
    run(50);
    const seconds = 4, t0 = performance.now();
    run(Math.round((seconds * SR) / 128));
    const factor = (seconds * 1000) / (performance.now() - t0);
    console.log(`FM, 6 voices x 8 operators: ${factor.toFixed(1)} x real time`);
    expect(factor).toBeGreaterThan(3);
  });
});

const PATCHES = join(homedir(), "Personal Repo/circuit-hacks-rc/docs/patches");

describe.skipIf(!existsSync(PATCHES))("upstream's FM patches", () => {
  it("all sound, stay finite and end", () => {
    let count = 0;
    const endless: string[] = [], silent: string[] = [];
    for (const name of readdirSync(PATCHES).filter((n) => n.endsWith(".ctm"))) {
      const bytes = new Uint8Array(readFileSync(join(PATCHES, name)));
      const patch = parseOwnPatch(bytes.subarray(0, 172));
      if (patch?.engine !== "fm") continue;
      count++;
      const { v, f } = voice(patch, parseFm8Record(bytes.subarray(172)), 60);
      const held = render(v, f, 1);
      v.release();
      const tail = render(v, f, 0.5);
      for (let i = 0; i < 60 && !v.finished; i++) render(v, f, 0.5);
      expect(held.every(Number.isFinite) && tail.every(Number.isFinite), name).toBe(true);
      expect(peak(held), name).toBeLessThan(2.1);
      if (peak(held) < 0.01) silent.push(name);
      if (!v.finished) endless.push(name);
    }
    expect(count).toBeGreaterThan(0);
    expect(silent).toEqual([]);
    expect(endless).toEqual([]);
  }, 60000);
});
