// Synthetic CTM1 records built from the documented layout (circuit-hacks-rc patchtool.py, mpatch.py,
// modmx.py, p4dest.py, fmeng.py, vmode.py, oscmod.py, wtui.py, fm8store.py). No real patch data.
import { describe, expect, it } from "vitest";
import {
  FM8_EXT0, FM8_PARAMS, OWN_BLOCKS, OWN_FIELDS, OWN_MATRIX_DESTINATIONS, OWN_PAD_LEN, OWN_PARAMS, buildOwnPatch, fm8RecordBytes,
  initOwnPatchBytes, ownDisplayValue, ownEngine, ownPatchPages, ownPatchState, parseFm8Record, parseOwnPatch, sealOwnBlock, sealOwnPatch,
} from "./ownsynth.ts";
import { bankOwnPatch, RECORD } from "./bank.ts";
import { PATCH_SIZE } from "./format.ts";

/** A record with every block present, the way the final builds save one. */
function fullRecord(): Uint8Array {
  const b = initOwnPatchBytes();
  b[4] = 0b0001_0011;                                         // on, oscillator, two oscillators
  b[5] = 1 | (3 << 1);                                        // step-drummer on, pitch row → FM
  b[6] = 0xf0;                                                // code 1 (filter) = −16
  b[22] = 70;                                                 // code 17 (TUNE) = 70 (stored, out of range)
  sealOwnPatch(b);
  b.set([..."Test Pad        "].map((c) => c.charCodeAt(0)), 44);
  const M = OWN_BLOCKS.matrix.at;
  b.set([0x4d, 0x58, 1], M);
  b.fill(0, M + 3, M + 19);
  b[M + 3] = 1 + 16 * 4 + 7;                                  // velocity → destination 5 (code 1, filter), step 7
  b[M + 5] = (1 + 16 * 32) & 0xff; b[M + 6] = (1 + 16 * 32) >> 8;   // note → the 33rd destination (code 34)
  b.set([16, 16, 16, 0], M + 19);
  sealOwnBlock(b, "matrix");
  b.set([0x50, 0x34, 1, 17, 8, 15, 3, 1, 2, 11, 9], OWN_BLOCKS.page4.at); sealOwnBlock(b, "page4");
  b.set([0x46, 0x4d, 2, 0, 11, 11, 11, 11, 127, 64, 48, 32, 64, 64, 64, 64, 8, 0, 0, 64], OWN_BLOCKS.fm.at); sealOwnBlock(b, "fm");
  b.set([0xb6, 0x50 + 3, 10, 20], OWN_BLOCKS.voice.at);
  b.set([0x4e, 0x53, 1, 5, 6, 7, 20, 4, 22, 31, 10], OWN_BLOCKS.nonSeq.at); sealOwnBlock(b, "nonSeq");
  b.set([0xc5, 0, 0, 0, 0, 0, 0], OWN_BLOCKS.oneOsc.at); sealOwnBlock(b, "oneOsc");
  b.set([0xb7, 0, 9, 54, 55, 56, 57, 58, 59, 60, 61, 62], OWN_BLOCKS.wavetable.at); sealOwnBlock(b, "wavetable");
  b.set([0xc4, 1, 2, 3, 0xfd, 0, 0], OWN_BLOCKS.oscMod.at); sealOwnBlock(b, "oscMod");
  return b;
}

describe("own-synth record", () => {
  it("has a field registry that tiles the 172 bytes and is never `verified`", () => {
    let at = 0;
    for (const f of OWN_FIELDS) { expect(f.offset, f.id).toBe(at); at += f.size; }
    expect(at).toBe(OWN_PAD_LEN);
    expect(OWN_FIELDS.every((f) => f.status !== "verified")).toBe(true);
  });

  it("lists the 34 codes with defaults inside their ranges and 33 matrix destinations", () => {
    expect(OWN_PARAMS.map((q) => q.code)).toEqual(Array.from({ length: 34 }, (_, i) => i + 1));
    for (const q of OWN_PARAMS) expect(q.default >= q.min && q.default <= q.max, q.id).toBe(true);
    expect(OWN_MATRIX_DESTINATIONS).toHaveLength(33);
    expect(new Set(OWN_MATRIX_DESTINATIONS).size).toBe(33);
    expect(OWN_MATRIX_DESTINATIONS).not.toContain(14);
  });

  it("reads empty filler and stray bytes as no patch, and a wrong sum as bad-sum", () => {
    expect(parseOwnPatch(new Uint8Array(OWN_PAD_LEN).fill(0xff))).toBeNull();
    expect(ownPatchState(new Uint8Array([0x43, 0x54, 0x4d]))).toBe("empty");
    const b = initOwnPatchBytes();
    expect(ownPatchState(b)).toBe("ok");
    b[40] = (b[40]! + 1) & 0xff;
    expect(parseOwnPatch(b)?.state).toBe("bad-sum");
  });

  it("decodes the initial patch: oscillator, triangle LFO, no blocks", () => {
    const p = parseOwnPatch(initOwnPatchBytes())!;
    expect(p).toMatchObject({ state: "ok", engine: "osc", version: 2, lfoShape: 2, name: "" });
    expect(p.codes[6]).toBe(127);                             // sustain
    expect(p.matrix.state).toBe("absent");
    expect(p.voice.state).toBe("absent");
  });

  it("decodes every block of a full record", () => {
    const p = parseOwnPatch(fullRecord())!;
    expect(p.name).toBe("Test Pad");
    expect(p.flags).toMatchObject({ on: true, oscillator: true, dual: true, route: false });
    expect(p.stepDrummer).toMatchObject({ enabled: true, destination: 3 });
    expect(p.codes[0]).toBe(-16);
    expect(p.matrix.state).toBe("ok");
    expect(p.matrix.slots[0]).toMatchObject({ source: "Velocity", destination: OWN_MATRIX_DESTINATIONS[4], amountStep: 7 });
    expect(p.matrix.slots[1]).toMatchObject({ destination: 34, amountStep: 0 });
    expect(p.matrix.slots[2]).toMatchObject({ position: 0, destination: null });
    expect(p.page4).toEqual({ state: "ok", codes: [17, 8, 15, 3, 1, 2, 11, 9] });
    expect(p.nonSeq.codes).toEqual([5, 6, 7, 20, 4, 22, 31, 10]);
    expect(p.fm).toMatchObject({ state: "ok", version: 2, on: false });
    expect(p.voice).toEqual({ state: "ok", mode: 3, glide: 10, detune: 20 });
    expect(p.wavetable).toMatchObject({ state: "ok", on: false, frames: 9 });
    expect(p.oscMod).toEqual({ state: "ok", depths: [1, 2, 3, -3, 0, 0] });
  });

  it("refines the engine with the FM and wavetable blocks", () => {
    expect(ownEngine(0, false, false)).toBe("off");
    expect(ownEngine(0b0001, false, false)).toBe("line");
    expect(ownEngine(0b0101, false, false)).toBe("fx-seq");
    expect(ownEngine(0b1001, false, false)).toBe("sample");
    expect(ownEngine(0b0111, false, false)).toBe("va-drum");
    expect(ownEngine(0b1111, false, false)).toBe("va-drum");
    expect(ownEngine(0b1011, false, false)).toBe("granular");
    expect(ownEngine(0b0011, true, false)).toBe("fm");
    expect(ownEngine(0b0011, false, true)).toBe("wavetable");
    const b = fullRecord();
    b[OWN_BLOCKS.fm.at + 3] = 1; sealOwnBlock(b, "fm");
    expect(parseOwnPatch(b)!.engine).toBe("fm");
  });

  it("marks a block with a wrong check byte, and keeps it out of the engine choice", () => {
    const b = fullRecord();
    b[OWN_BLOCKS.fm.at + 3] = 1;                              // FM on, check byte not redone
    const p = parseOwnPatch(b)!;
    expect(p.fm.state).toBe("bad-check");
    expect(p.engine).toBe("osc");
  });

  it("round-trips byte for byte: initial, full, damaged, short and random records", () => {
    const cases = [initOwnPatchBytes(), fullRecord()];
    const damaged = fullRecord(), mxCheck = OWN_BLOCKS.matrix.at + 23;
    damaged[40] = damaged[40]! ^ 0x55; damaged[mxCheck] = damaged[mxCheck]! ^ 1; cases.push(damaged);
    let s = 7;
    for (let n = 0; n < 50; n++) {
      const r = new Uint8Array(OWN_PAD_LEN).map(() => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) >>> 24));
      r.set([0x43, 0x54, 0x4d, 0x31]);
      if (n % 2) sealOwnPatch(r);
      cases.push(r);
    }
    for (const c of cases) expect(Array.from(buildOwnPatch(parseOwnPatch(c)!))).toEqual(Array.from(c));
    const short = initOwnPatchBytes().subarray(0, 64);         // an old 64-byte .ctm file: the rest reads as empty
    expect(Array.from(buildOwnPatch(parseOwnPatch(short)!))).toEqual([...short, ...new Array<number>(OWN_PAD_LEN - 64).fill(0xff)]);
  });

  it("builds an edited copy with the sums redone, and nothing else changed", () => {
    const before = fullRecord();
    const p = parseOwnPatch(before)!;
    p.codes[1] = 99;                                          // resonance
    p.page4.codes[0] = 5;
    const after = buildOwnPatch(p);
    const changed = Array.from(after.keys()).filter((i) => after[i] !== before[i]);
    expect(changed).toEqual([7, 40, OWN_BLOCKS.page4.at + 3, OWN_BLOCKS.page4.at + 11]);
    expect(parseOwnPatch(after)).toMatchObject({ state: "ok", page4: { state: "ok" } });
  });

  it("shows values in their own terms, granular codes included", () => {
    expect(ownDisplayValue(16, 40, "osc")).toBe("HP 12");
    expect(ownDisplayValue(19, 0, "osc")).toBe("Sine");
    expect(ownDisplayValue(19, 63, "osc")).toBe("Triangle → Saw 50 %");
    expect(ownDisplayValue(1, -16, "osc")).toBe("−16");
    expect(ownDisplayValue(26, 2, "granular")).toBe("Stretch");
    expect(ownDisplayValue(17, -12, "granular")).toBe("−12");
  });

  it("gives each engine its pages", () => {
    const titles = (b: Uint8Array): string[] => ownPatchPages(parseOwnPatch(b)!).map((x) => x.title);
    expect(titles(fullRecord())).toEqual(["Engine", "VCA-VCF", "OSC 1", "OSC 2", "OSC mod", "Modulation", "Matrix", "Sequenceable knobs", "Non-sequenceable knobs", "FM", "Wavetable"]);
    const g = initOwnPatchBytes(); g[4] = 0b1011; sealOwnPatch(g);
    const gp = ownPatchPages(parseOwnPatch(g)!);
    expect(gp.map((x) => x.title)).toEqual(["Engine", "VCA-VCF", "Granular", "Modulation", "Matrix"]);
    expect(gp[2]!.rows[0]).toMatchObject({ code: 17, label: "Pitch", min: -24, max: 24 });
    const d = initOwnPatchBytes(); d[4] = 0b0111; sealOwnPatch(d);
    expect(ownPatchPages(parseOwnPatch(d)!)[1]!.rows.find((r) => r.code === 7)?.label).toBe("Pitch decay");
    const off = initOwnPatchBytes(); off[4] = 0; sealOwnPatch(off);
    expect(titles(off)).toEqual(["Engine"]);
  });
});

describe("8-operator FM record", () => {
  const params = Array.from({ length: FM8_PARAMS }, (_, i) => (i * 7) % 100);

  it("checks its sum and reads the globals", () => {
    const r = fm8RecordBytes(params);
    const f = parseFm8Record(r)!;
    expect(f.state).toBe("ok");
    expect(f.algorithm).toBe(params[200]);
    expect(f.levels[1]).toBe(params[24 + 16]);
    r[10] = r[10]! ^ 1;
    expect(parseFm8Record(r)!.state).toBe("bad-sum");
    expect(parseFm8Record(new Uint8Array(224).fill(0xff))).toBeNull();
  });

  it("is found past byte 4 096 of a bank when the FM block says version 3", () => {
    const bank = new Uint8Array(FM8_EXT0 + RECORD * 2 + 224).fill(0xff);
    const pad = fullRecord();
    pad[OWN_BLOCKS.fm.at + 2] = 3; pad[OWN_BLOCKS.fm.at + 3] = 1; sealOwnBlock(pad, "fm");
    bank.set(pad, RECORD * 2 + PATCH_SIZE);
    bank.set(fm8RecordBytes(params), FM8_EXT0 + RECORD * 2);
    const got = bankOwnPatch(bank, 2)!;
    expect(got.patch.engine).toBe("fm");
    expect(got.fm8?.state).toBe("ok");
    expect(ownPatchPages(got.patch, got.fm8).map((x) => x.title)).toContain("FM (8 operators)");
    expect(bankOwnPatch(bank, 0)).toBeNull();
    expect(bankOwnPatch(bank, 9)).toBeNull();
  });
});
