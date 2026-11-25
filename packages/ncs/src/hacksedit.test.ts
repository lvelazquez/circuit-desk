import { describe, expect, it } from "vitest";
import * as L from "./layout.ts";
import { changedRanges, clearPattern } from "./edit.ts";
import { rcDrumStepMod, rcNoteStepMod, readArpeggiator, readArpSettings, readDrumStepBytes, readPlayOrder, chainRulesBlocked, readChainRules, readHacksChains, readPatternRule } from "./hacks.ts";
import { writeArpeggiator, writeChainMode, writeChainRule, writeSceneChainSettings, writeDrumStepMod, writeNoteStepMod, writePlayOrder } from "./hacksedit.ts";
import { openProject, readTrailer, type Project } from "./project.ts";
import { noisyProject, withXln1 } from "./testing.ts";

const diff = (a: Uint8Array, b: Uint8Array): number[] => {
  expect(b.length).toBe(a.length);
  return Array.from(a.keys()).filter((i) => a[i] !== b[i]);
};
const noteAt = (t: number, i: number, s: number): number => L.notePatternOffset(t, i) + s * L.STEP;

/** A noisy project (every byte random) whose step has a note, and no "DQ" mark. */
function noisy(): Project {
  const b = noisyProject(7);
  b[noteAt(0, 1, 3)]! |= 1;
  b[L.drumPatternOffset(2, 1) + 3] = 90;
  b[L.TAIL + 998] = 0;
  return openProject(b);
}

describe("note step mods (release-candidate layout)", () => {
  it("writes byte 2 whole and only the named bits of byte 3", () => {
    const p = noisy(), at = noteAt(0, 1, 3);
    const b = p.bytes.slice();
    b[at + 2] = 0xff; b[at + 3] = 0x88;                      // bits 3 and 7 are not ours
    const q = writeNoteStepMod({ bytes: b }, 0, 1, 3, { frequency: 4, mutate: 5, dynamics: 6 });
    expect([q.bytes[at + 2], q.bytes[at + 3]]).toEqual([5, 0x88 | 3 | (6 << 4)]);
    expect(diff(b, q.bytes)).toEqual([at + 2, at + 3]);
    expect(rcNoteStepMod(q.bytes[at + 2]!, q.bytes[at + 3]!)).toEqual({ frequency: 4, mutate: 5, dynamics: 6 });
  });

  it("changes one field and keeps the others, and nothing when the value is the same", () => {
    const p = writeNoteStepMod(noisy(), 0, 1, 3, { frequency: 2, mutate: 3, dynamics: 1 });
    const q = writeNoteStepMod(p, 0, 1, 3, { dynamics: 7 });
    expect(diff(p.bytes, q.bytes)).toEqual([noteAt(0, 1, 3) + 3]);
    expect(writeNoteStepMod(q, 0, 1, 3, { dynamics: 7 })).toBe(q);
  });

  it("refuses a step without notes and values the pads cannot set", () => {
    const b = noisy().bytes.slice();
    b[noteAt(0, 1, 4)] = 0; b[noteAt(0, 1, 4) + 2] = 0; b[noteAt(0, 1, 4) + 3] = 0;
    expect(() => writeNoteStepMod({ bytes: b }, 0, 1, 4, { frequency: 2 })).toThrow(/no notes/);
    for (const e of [{ frequency: 9 }, { frequency: 0 }, { mutate: 8 }, { dynamics: 8 }]) expect(() => writeNoteStepMod(noisy(), 0, 1, 3, e)).toThrow(RangeError);
  });

  it("keeps an extra-lanes sum that matched, since the lanes are tied to MIDI 1/2's patterns", () => {
    const b = noisy().bytes.slice();
    b[noteAt(2, 0, 0)]! |= 1;
    const p = openProject(withXln1(b, { 0: [{ code: 1, points: [[0, 0, 10]] }] }));
    expect(readTrailer(p).extraLanes!.sumMatches).toBe(true);
    const q = writeNoteStepMod(p, 2, 0, 0, { frequency: ((p.bytes[noteAt(2, 0, 0) + 3]! & 7) + 1) % 8 + 1 });
    expect(readTrailer(q).extraLanes!.sumMatches).toBe(true);
  });

  it("labels the changed bytes as partial, and a cleared pattern's zeroes as the stock's", () => {
    const b = noisy().bytes.slice(), at = noteAt(0, 1, 3);
    b[at + 2] = 0; b[at + 3] = 0;
    const q = writeNoteStepMod({ bytes: b }, 0, 1, 3, { mutate: 2 });
    expect(changedRanges(b, q.bytes)).toEqual([{ offset: at + 2, length: 1, field: "Synth 1 pattern 2: CIRCUIT-HACKS step mods", status: "partial" }]);
    expect(changedRanges(q.bytes, clearPattern(q, 0, 1).bytes).every((r) => r.status !== "partial" || !r.field.includes("step mods"))).toBe(true);
  });
});

describe("drum step mods (release-candidate layout)", () => {
  it("marks the project the first time, clearing the step bytes of all 32 drum patterns and nothing else", () => {
    const p = noisy();
    expect(readDrumStepBytes(p, 2, 1)).toBeNull();
    const q = writeDrumStepMod(p, 2, 1, 3, { frequency: 3, mutate: 2, dynamics: 5 });
    expect([q.bytes[L.TAIL + 998], q.bytes[L.TAIL + 999]]).toEqual([0x44, 0x51]);
    const mine = L.drumPatternOffset(2, 1) + 0x88 + 3;
    expect(q.bytes[mine]).toBe(5 | (2 << 3) | (2 << 6));
    expect(rcDrumStepMod(q.bytes[mine]!)).toEqual({ frequency: 3, mutate: 2, dynamics: 5 });
    const allowed = new Set([L.TAIL + 998, L.TAIL + 999]);
    for (let d = 0; d < 4; d++) for (let i = 0; i < 8; i++) for (let s = 0; s < 32; s++) {
      const at = L.drumPatternOffset(d, i) + 0x88 + s;
      allowed.add(at);
      if (at !== mine) expect(q.bytes[at]).toBe(0);
    }
    expect(diff(p.bytes, q.bytes).every((i) => allowed.has(i))).toBe(true);
    expect(changedRanges(p.bytes, q.bytes).every((r) => r.status === "partial")).toBe(true);
  });

  it("then changes only that step's byte", () => {
    const p = writeDrumStepMod(noisy(), 2, 1, 3, { frequency: 2 });
    const q = writeDrumStepMod(p, 2, 1, 3, { mutate: 3 });
    expect(diff(p.bytes, q.bytes)).toEqual([L.drumPatternOffset(2, 1) + 0x88 + 3]);
  });

  it("does not mark a project for an off value, and refuses a step without a hit or a mutate above 3", () => {
    const p = noisy();
    expect(writeDrumStepMod(p, 2, 1, 3, { frequency: 1, mutate: 0, dynamics: 0 })).toBe(p);
    const b = p.bytes.slice();
    b[L.drumPatternOffset(2, 1) + 4] = 0;
    expect(() => writeDrumStepMod({ bytes: b }, 2, 1, 4, { frequency: 2 })).toThrow(/no hit/);
    expect(() => writeDrumStepMod(p, 2, 1, 3, { mutate: 4 })).toThrow(RangeError);
  });
});

describe("play order", () => {
  it("writes settings byte 7 and sets the direction forward, on note and drum patterns", () => {
    for (const [t, sett] of [[2, L.notePatternOffset(2, 3) + L.SETT], [6, L.drumPatternOffset(2, 3) + L.DSETT]] as const) {
      const b = noisy().bytes.slice();
      b.set([31, 0, 3, 2], sett); b[sett + 7] = 0;
      const q = writePlayOrder({ bytes: b }, t, 3, "deconstructed");
      expect(diff(b, q.bytes)).toEqual([sett + 3, sett + 7]);
      expect([q.bytes[sett + 3], q.bytes[sett + 7]]).toEqual([0, 2]);
      expect(readPlayOrder(q, t, 3)).toBe("deconstructed");
      expect(changedRanges(b, q.bytes).map((r) => r.status)).toEqual(["verified", "partial"]);
      const off = writePlayOrder(q, t, 3, null);
      expect(diff(q.bytes, off.bytes)).toEqual([sett + 7]);
      expect(readPlayOrder(off, t, 3)).toBeNull();
    }
  });

  it("leaves a byte that holds no order alone when turned off", () => {
    const b = noisy().bytes.slice();
    b[L.notePatternOffset(0, 0) + L.SETT + 7] = 9;
    const p = { bytes: b };
    expect(writePlayOrder(p, 0, 0, null)).toBe(p);
  });
});

describe("arpeggiator", () => {
  const block = (offset: number): number => L.TAIL + offset;

  it("starts a block that is not whole, zeroed, and signs it as the firmware does", () => {
    const p = noisy();                                        // random bytes where the blocks go
    const q = writeArpeggiator(p, 1, 2, { on: true, order: "fractal", rate: 3 });
    expect(String.fromCharCode(...q.bytes.subarray(block(280), block(284)))).toBe("ARP1");
    const data = q.bytes.subarray(block(285), block(317));
    expect(Array.from(data).map((v, i) => (i === 10 ? v : v === 0))).toEqual(Array.from({ length: 32 }, (_, i) => (i === 10 ? 0x80 | 4 | (4 << 3) : true)));
    expect(q.bytes[block(284)]).toBe((0x5a + 0xa4) & 0xff);
    expect(diff(p.bytes, q.bytes).every((i) => i >= block(280) && i < block(317))).toBe(true);
    expect(readArpeggiator(q, 1, 2)).toMatchObject({ order: "fractal", rate: 3 });
    expect(changedRanges(p.bytes, q.bytes).every((r) => r.field === "CIRCUIT-HACKS arpeggiator" && r.status === "partial")).toBe(true);
  });

  it("keeps other patterns and the settings not named, and the order while off", () => {
    const p = writeArpeggiator(writeArpeggiator(noisy(), 0, 0, { on: true, order: "down" }), 3, 7, { on: true, order: "random", rate: 0 });
    const q = writeArpeggiator(p, 3, 7, { on: false });
    expect(diff(p.bytes, q.bytes)).toEqual([block(284), block(285 + 31)]);
    expect(readArpeggiator(q, 3, 7)).toBeNull();
    expect(readArpSettings(q, 3, 7)).toMatchObject({ on: false, order: "random", rate: 0 });
    expect(readArpeggiator(q, 0, 0)).toMatchObject({ order: "down", rate: null });
  });

  it("writes the modifiers into their own block, only while on", () => {
    expect(() => writeArpeggiator(noisy(), 0, 0, { groove: 2 })).toThrow(/on first/);
    const p = writeArpeggiator(noisy(), 0, 0, { on: true });
    const q = writeArpeggiator(p, 0, 0, { spread: 2, octaveEvery: 3, groove: 1, reset: 2 });
    expect(q.bytes[block(325)]).toBe(2 | (3 << 2) | (1 << 4) | (2 << 6));
    expect(diff(p.bytes, q.bytes).every((i) => i >= block(320) && i < block(357))).toBe(true);
    expect(readArpeggiator(q, 0, 0)).toMatchObject({ spread: 2, octaveEvery: 3, groove: 1, reset: 2 });
    expect(writeArpeggiator(q, 0, 0, { groove: 1 })).toBe(q);
  });

  it("changes nothing when there is nothing to set", () => {
    const p = noisy();
    expect(writeArpeggiator(p, 0, 0, { on: false })).toBe(p);
  });
});

describe("chain rules of the release candidates", () => {
  const T = L.TAIL;
  /** A project without anything of the later builds, and no good "CTC1" block. */
  const base = (): Project => {
    const b = noisy().bytes.slice(0, L.SESS_SIZE);
    for (let t = 0; t < 8; t++) for (let i = 0; i < 8; i++) b.fill(0, (t < 4 ? L.notePatternOffset(t, i) + L.SETT : L.drumPatternOffset(t - 4, i) + L.DSETT) + 4, (t < 4 ? L.notePatternOffset(t, i) + L.SETT : L.drumPatternOffset(t - 4, i) + L.DSETT) + 7);
    b[T] = 0;
    return { bytes: b };
  };

  it("writes a rule into settings bytes 4..6 and starts the block as the firmware does", () => {
    const p = base(), at = L.drumPatternOffset(1, 2) + L.DSETT + 4;
    const q = writeChainRule(p, 5, 2, { times: 3, b: 4, c: null });
    expect(Array.from(q.bytes.subarray(at, at + 3))).toEqual([3, 5, 0]);
    expect(String.fromCharCode(...q.bytes.subarray(T, T + 4))).toBe("CTC1");
    expect(q.bytes[T + 4]).toBe((16 ^ 0x5a) & 0xff);            // sixteen repeats of 1
    expect(diff(p.bytes, q.bytes).every((i) => (i >= at && i < at + 3) || (i >= T && i < T + 48))).toBe(true);
    expect(readPatternRule(q, 5, 2)).toEqual({ times: 3, b: 4, c: null });
    expect(changedRanges(p.bytes, q.bytes).every((r) => r.status === "partial")).toBe(true);
    const gone = writeChainRule(q, 5, 2, null);
    expect(diff(q.bytes, gone.bytes)).toEqual([at, at + 1]);
  });

  it("turns chain mode and scene settings on with the checksum kept, and the reader runs the rules", () => {
    let p = writeChainRule(base(), 0, 0, { times: 2, b: 1, c: 2 });
    p = writeChainMode(p, true);
    p = writeSceneChainSettings(p, 3, { chainMode: true, repeats: 4 });
    expect([p.bytes[T + 5], p.bytes[T + 11], p.bytes[T + 27]]).toEqual([0xff, 0xff, 4]);
    expect(readChainRules(p)![0]![0]).toEqual({ times: 2, b: 1, c: 2 });
    expect(readHacksChains(p)).toMatchObject({ chainMode: true });
    expect(readHacksChains(p)!.scenes[3]).toMatchObject({ chainMode: true, repeats: 4 });
    expect(writeChainMode(p, true)).toBe(p);
    const q = writeSceneChainSettings(p, 3, { repeats: 1 });
    expect(diff(p.bytes, q.bytes)).toEqual([T + 4, T + 27]);
  });

  it("refuses a project holding the later builds' data, and impossible rules", () => {
    expect(() => writeChainRule(openProject(withXln1(base().bytes, {})), 0, 0, { times: 1, b: 1, c: null })).toThrow(/beta or alpha/);
    for (const r of [{ times: 0, b: 1, c: null }, { times: 9, b: 1, c: null }, { times: 1, b: 0, c: null }, { times: 1, b: 8, c: null }]) {
      expect(() => writeChainRule(base(), 0, 0, r)).toThrow(RangeError);
    }
    expect(chainRulesBlocked(base())).toBeNull();
  });
});
