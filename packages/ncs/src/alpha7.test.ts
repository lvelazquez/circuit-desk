// CIRCUIT-HACKS Alpha 7 data an edit must not lose. The firmware drops an appended section whose sum
// no longer matches the patterns (or scenes) it belongs to. Layouts read from the firmware's builder;
// none of it is checked against a device.
import { describe, expect, it } from "vitest";
import * as L from "./layout.ts";
import { clearPattern, copyPattern, patternIsEmpty, removeOwnSynth, writeLane, writeNotePattern, writeScene } from "./edit.ts";
import { readChainRules, readExtraLanes } from "./hacks.ts";
import { openProject, readNotePattern, readTrailer, type Project } from "./project.ts";
import { TRAILER_FIELDS } from "./registry.ts";
import { blankProject, setChains, withMacro2Lanes, withScn3, withXln1 } from "./testing.ts";

/** A note on step 1 of pattern `index` of note track `track`. */
function note(b: Uint8Array, track: number, index: number): void {
  const o = L.notePatternOffset(track, index);
  b[o] = 1; b.set([60, 6, 0, 90], o + 4);
}

const m2Block = (p: Project, block: number): Uint8Array => p.bytes.slice(L.M2L_AT + L.M2L_HEADER + block * L.M2L_BLOCK, L.M2L_AT + L.M2L_HEADER + (block + 1) * L.M2L_BLOCK);
const bitmap = (p: Project, at: number): number => new DataView(p.bytes.buffer).getUint16(at + 6, true);

/** Synth 1 pattern 1 with a note and Macros 2 lanes on knobs 1 and 8. */
function synthProject(): Project {
  const b = blankProject("M2");
  note(b, 0, 0);
  return openProject(withMacro2Lanes(b, { 0: [[0, 0, 0, 10], [7, 31, 1, 127]] }));
}

/** Whole files are compared as one boolean: a diff of 190 000 bytes takes minutes to print. */
const same = (a: Uint8Array, b: Uint8Array): boolean => Buffer.from(a).equals(Buffer.from(b));

describe("the registry", () => {
  it("lists the appended sections one after another", () => {
    let at = L.SESS_SIZE;
    for (const f of TRAILER_FIELDS) { expect(f.offset).toBe(at); at += f.size; }
    expect(at).toBe(L.M2L_AT + L.M2L_HEADER + L.M2L_DATA);
  });
});

describe("Macros 2 lanes (M2L1)", () => {
  it("are reported, with whether the device would load them", () => {
    const p = synthProject();
    expect(p.bytes.length).toBe(187_392 + 16 + 8_192);
    expect(readTrailer(p).macro2Lanes?.sumMatches).toBe(true);
    expect(readTrailer(openProject(blankProject())).macro2Lanes).toBeNull();
  });

  it("stay loadable after edits to Synth patterns", () => {
    const p = synthProject();
    const m = readNotePattern(p, 0, 0);
    m.steps[4]!.units[0] = { on: true, note: 62, gate: 6, tie: false, micro: 0, velocity: 80 };
    for (const q of [
      writeNotePattern(p, 0, 0, m),
      writeLane(p, 1, 3, 0, Array.from({ length: L.LANE }, () => 5)),
      copyPattern(p, 0, 0, 1, 2),
      clearPattern(p, 0, 0),
    ]) {
      expect(readTrailer(q).macro2Lanes?.sumMatches).toBe(true);
      expect(q.bytes.length).toBe(p.bytes.length);
    }
  });

  it("stay loadable when removing an own synth rewrites blocks in Synth patterns", () => {
    const b = blankProject("FM8");
    for (let k = 0; k < 8; k++) b.set([0xc8, k], L.notePatternOffset(0, k) + L.SETT + 8);
    const p = openProject(withMacro2Lanes(b, { 0: [[0, 0, 0, 10]] }));
    const q = removeOwnSynth(p, 0);
    expect(same(q.bytes, p.bytes)).toBe(false);
    expect(readTrailer(q).macro2Lanes?.sumMatches).toBe(true);
  });

  it("are left alone when the device has already dropped them", () => {
    const bytes = synthProject().bytes.slice();
    bytes[L.M2L_AT + L.M2L_SUM_AT]! ^= 1;
    const p = openProject(bytes);
    const q = copyPattern(p, 0, 0, 1, 2);
    expect(readTrailer(q).macro2Lanes?.sumMatches).toBe(false);
    expect(same(q.bytes.subarray(L.SESS_SIZE), p.bytes.subarray(L.SESS_SIZE))).toBe(true);
  });

  it("travel with a copied pattern, and go with a cleared one", () => {
    const p = synthProject();
    const q = copyPattern(p, 0, 0, 1, 2);
    expect(m2Block(q, 10)).toEqual(m2Block(p, 0));
    expect(bitmap(q, L.M2L_AT)).toBe((1 << 0) | (1 << 10));
    // Copying a pattern without lanes over one with them leaves none to play against the new notes.
    const r = copyPattern(q, 0, 1, 1, 2);
    expect(bitmap(r, L.M2L_AT)).toBe(1);
    expect(m2Block(r, 10).every((v) => v === 0xff)).toBe(true);
    const c = clearPattern(p, 0, 0);
    expect(m2Block(c, 0).every((v) => v === 0xff)).toBe(true);
    expect(bitmap(c, L.M2L_AT)).toBe(0);
  });

  it("make a pattern used even without notes", () => {
    const p = openProject(withMacro2Lanes(blankProject(), { 9: [[2, 5, 0, 64]] }));
    expect(patternIsEmpty(p, 1, 1)).toBe(false);
    expect(patternIsEmpty(p, 1, 2)).toBe(true);
  });
});

describe("extra lanes of the own synth (XLN1)", () => {
  const project = (): Project => {
    const b = blankProject("XL");
    note(b, 2, 0);
    return openProject(withXln1(b, { 0: [{ code: 5, points: [[0, 0, 40], [8, 1, 90]] }] }));
  };

  it("travel with a copied pattern, and go with a cleared one", () => {
    const p = project();
    const q = copyPattern(p, 2, 0, 3, 4);
    expect(readExtraLanes(q)![1]![4]).toEqual(readExtraLanes(p)![0]![0]);
    expect(readExtraLanes(q)![0]![0]).toEqual(readExtraLanes(p)![0]![0]);
    expect(readExtraLanes(copyPattern(q, 2, 1, 3, 4))![1]![4]).toEqual([]);
    expect(readExtraLanes(clearPattern(q, 2, 0))![0]![0]).toEqual([]);
  });

  it("make a pattern used even without notes", () => {
    const p = openProject(withXln1(blankProject(), { 10: [{ code: 5, points: [[0, 0, 40]] }] }));
    expect(patternIsEmpty(p, 3, 2)).toBe(false);
    expect(patternIsEmpty(p, 3, 3)).toBe(true);
  });
});

describe("scene chains (SCN3)", () => {
  it("stay loadable after a scene is stored", () => {
    const p = openProject(withScn3(blankProject(), { scenes: { 0: { 2: 0x0101 } } }));
    expect(readTrailer(p).sceneChains?.sumMatches).toBe(true);
    const q = writeScene(p, 3, Array.from({ length: 8 }, () => ({ first: 1, last: 2 })));
    expect(readTrailer(q).sceneChains?.sumMatches).toBe(true);
    expect(q.bytes.subarray(L.SCN3_AT + L.SCN3_HEADER)).toEqual(p.bytes.subarray(L.SCN3_AT + L.SCN3_HEADER));
  });
});

describe("settings bytes 4..6 (Macros 2 knobs, global macro view)", () => {
  /** Where Alpha 7 keeps them: Synth patterns 1–5 bytes 4/5 and 1–8 byte 6; MIDI 1 / 2 pattern 8 bytes 4..6. */
  const seeded = (): Project => {
    const b = blankProject("Blocks");
    note(b, 0, 0);
    for (let t = 0; t < 4; t++) for (let i = 0; i < 8; i++) b.set([1 + i, 2 + ((i + 1) % 7), 3], L.notePatternOffset(t, i) + L.SETT + 4);
    return openProject(b);
  };

  it("stay at their pattern through copy and clear", () => {
    const p = seeded();
    const q = clearPattern(copyPattern(p, 0, 0, 0, 3), 0, 4);
    for (let i = 0; i < 8; i++) {
      const o = L.notePatternOffset(0, i) + L.SETT + 4;
      expect(q.bytes.subarray(o, o + 3)).toEqual(p.bytes.subarray(o, o + 3));
    }
  });

  it("are not read as the RC builds' chain rules in an Alpha 7 project", () => {
    const rc = seeded().bytes.slice();
    setChains(rc, {});
    expect(readChainRules(openProject(rc))).not.toBeNull();
    // With a Macros 2 lane section.
    expect(readChainRules(openProject(withMacro2Lanes(rc, {})))).toBeNull();
    // With a Macros 2 knob block: bytes 4/5 of the synth's patterns 1..5, signed 0xD9.
    const knobs = blankProject();
    setChains(knobs, {});
    const rows = [3, 5, 4, 6, 2, 7, 1, 8];
    const block = [0xd9, (rows.reduce((a, v) => a + v, 0) ^ 0xa5) & 0xff, ...rows];
    block.forEach((v, k) => { knobs[L.notePatternOffset(0, k >> 1) + L.SETT + 4 + (k & 1)] = v; });
    for (let k = 0; k < 8; k++) knobs[L.notePatternOffset(0, k) + L.SETT + 6] = 3;
    expect(readChainRules(openProject(knobs))).toBeNull();
    // With the global macro view's block (0xD8, MIDI 2 pattern 8 byte 4): its grid shares MIDI 1 pattern 8.
    const view = blankProject();
    setChains(view, {});
    view.set([0xd8, 0x5a], L.notePatternOffset(3, 7) + L.SETT + 4);
    view.set([3, 5, 1], L.notePatternOffset(2, 7) + L.SETT + 4);
    expect(readChainRules(openProject(view))).toBeNull();
  });
});
