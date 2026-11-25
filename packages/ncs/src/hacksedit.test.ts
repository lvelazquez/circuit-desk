import { describe, expect, it } from "vitest";
import * as L from "./layout.ts";
import { changedRanges, clearPattern } from "./edit.ts";
import { rcDrumStepMod, rcNoteStepMod, readDrumStepBytes, readPlayOrder } from "./hacks.ts";
import { writeDrumStepMod, writeNoteStepMod, writePlayOrder } from "./hacksedit.ts";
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
