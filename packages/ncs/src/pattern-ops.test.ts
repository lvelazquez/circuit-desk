import { describe, expect, it } from "vitest";
import * as L from "./layout.ts";
import { changedRanges, clearPattern, copyPattern, patternIsEmpty, trackKind } from "./edit.ts";
import { openProject, readDrumPattern, readNotePattern, readTrailer } from "./project.ts";
import { blankProject, noisyProject, withModTrailer } from "./testing.ts";

/** A blank project with a note, a lane point and a short range on Synth 1 pattern 1, and a hit with a lane on Drum 2 pattern 3. */
function seeded() {
  const b = blankProject("Ops");
  const o = L.notePatternOffset(0, 0);
  b[o + 3 * L.STEP] = 1; b.set([60, 12, 2, 90], o + 3 * L.STEP + 4); b[o + 3 * L.STEP + 1] = 3;
  b[o + L.SETT] = 7; b[o + L.SETT + 1] = 1; b[o + L.SETT + 2] = 5; b[o + L.SETT + 3] = 2;
  b[o + L.LANE0 + L.LANE * 4 + 6] = 99;
  const d = L.drumPatternOffset(1, 2);
  b[d + 5] = 110; b[d + 32 + 5] = 2; b[d + 96 + 5] = 0b101;
  b[d + L.DLANE0 + L.LANE * 7] = 10;
  return openProject(b);
}

describe("pattern operations", () => {
  it("names the kind of each track", () => {
    expect([0, 1, 2, 3, 4, 7].map(trackKind)).toEqual(["synth", "synth", "midi", "midi", "drum", "drum"]);
  });

  it("tells empty patterns from ones with notes, hits or automation", () => {
    const p = seeded();
    expect(patternIsEmpty(p, 0, 0)).toBe(false);
    expect(patternIsEmpty(p, 0, 1)).toBe(true);
    expect(patternIsEmpty(p, 5, 2)).toBe(false);
    expect(patternIsEmpty(p, 5, 0)).toBe(true);
    // Automation alone makes a pattern used.
    const b = blankProject(); b[L.notePatternOffset(3, 4) + L.LANE0] = 1;
    expect(patternIsEmpty(openProject(b), 3, 4)).toBe(false);
  });

  it("clears a note pattern's steps and lanes, keeping its settings", () => {
    const p = seeded();
    const q = clearPattern(p, 0, 0);
    const m = readNotePattern(q, 0, 0);
    expect(m.steps.every((s) => s.probability === 7 && s.units.every((u) => !u.on))).toBe(true);
    expect(m.lanes.every((l) => l.every((v) => v === 0xff))).toBe(true);
    expect(m.settings).toEqual(readNotePattern(p, 0, 0).settings);
    expect(patternIsEmpty(q, 0, 0)).toBe(true);
    // The cleared steps are byte for byte a new project's.
    const o = L.notePatternOffset(0, 0);
    expect(q.bytes.subarray(o, o + L.SETT)).toEqual(blankProject().subarray(o, o + L.SETT));
    expect(new Set(changedRanges(p.bytes, q.bytes).map((r) => r.field))).toEqual(new Set(["Synth 1 pattern 1: steps", "Synth 1 pattern 1: automation"]));
  });

  it("clears a drum pattern", () => {
    const q = clearPattern(seeded(), 5, 2);
    expect(readDrumPattern(q, 1, 2).steps[5]).toEqual({ velocity: 0, probability: 7, sampleFlip: 0xff, microSteps: 0 });
    expect(patternIsEmpty(q, 5, 2)).toBe(true);
  });

  it("copies steps, settings and lanes across tracks of the same kind, and nothing else", () => {
    const p = seeded();
    const q = copyPattern(p, 0, 0, 1, 6);
    const a = readNotePattern(p, 0, 0), b = readNotePattern(q, 1, 6);
    expect(b.steps).toEqual(a.steps);
    expect(b.settings).toEqual(a.settings);
    expect(b.lanes).toEqual(a.lanes);
    const o = L.notePatternOffset(1, 6);
    for (const r of changedRanges(p.bytes, q.bytes)) {
      expect(r.offset).toBeGreaterThanOrEqual(o);
      expect(r.offset + r.length).toBeLessThanOrEqual(o + L.PAT);
      expect(r.status).not.toBe("unknown");
    }
    const d = readDrumPattern(copyPattern(p, 5, 2, 7, 0), 3, 0);
    expect(d.steps[5]).toMatchObject({ velocity: 110, probability: 2, microSteps: 0b101 });
    expect(d.lanes[7]![0]).toBe(10);
  });

  it("keeps the destination's unknown settings bytes", () => {
    const p = openProject(noisyProject(11));
    const q = copyPattern(p, 4, 0, 4, 1);
    const to = L.drumPatternOffset(0, 1);
    expect(q.bytes.subarray(to + L.DSETT + 4, to + L.DSETT + L.SETN)).toEqual(p.bytes.subarray(to + L.DSETT + 4, to + L.DSETT + L.SETN));
    expect(readDrumPattern(q, 0, 1).steps).toEqual(readDrumPattern(p, 0, 0).steps);
  });

  it("refuses copies between kinds and onto the same pattern", () => {
    const p = seeded();
    expect(() => copyPattern(p, 0, 0, 2, 0)).toThrow(/synth pattern can only be copied to a synth track/);
    expect(() => copyPattern(p, 0, 0, 4, 0)).toThrow(/drum track/);
    expect(() => copyPattern(p, 3, 2, 3, 2)).toThrow(/onto itself/);
    expect(() => copyPattern(p, 0, 8, 0, 0)).toThrow(/pattern must be/);
  });

  it("keeps the CIRCUIT-HACKS lane sum right after a copy into or a clear of MIDI 1/2", () => {
    const b = blankProject();
    b[L.notePatternOffset(2, 0) + 4 * L.STEP] = 1;
    const good = openProject(withModTrailer(b, 5));
    expect(readTrailer(copyPattern(good, 2, 0, 3, 5)).extraLanes?.sumMatches).toBe(true);
    expect(readTrailer(clearPattern(good, 2, 0)).extraLanes?.sumMatches).toBe(true);
  });
});
