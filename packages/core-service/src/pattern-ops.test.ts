import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { blankProject } from "../../ncs/src/testing.ts";
import { dispatch, EDIT_METHODS, SERVICE_METHODS } from "./rpc.ts";
import { ProjectService } from "./service.ts";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "cd-patternops-"));
  const dir = join(root, "Tracks", "01_Test", "Sessions");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "01_Ops.ncs"), blankProject("Ops"));
  const svc = new ProjectService({ library: root, copies: join(root, "Copies"), exports: join(root, "Exports"), socket: join(root, "s") });
  const { id } = svc.openProject(join(dir, "01_Ops.ncs"));
  // Synth 1 pattern 1: a note on step 3 at probability 4, steps 1–8, and a lane point.
  svc.setSteps(id, "Synth 1", 1, [{ step: 3, notes: [{ note: 64, velocity: 90, gate: 12, micro: 1 }], probability: 4 }]);
  svc.setPatternSettings(id, "Synth 1", 1, { lastStep: 8, syncRate: "1/8", direction: "reverse" });
  svc.setAutomation(id, "Synth 1", 1, 2, [{ step: 2, value: 77 }]);
  return { svc, id };
}

describe("pattern operations in the service", () => {
  it("copies steps, settings and automation as one undoable edit", () => {
    const { svc, id } = fixture();
    const edits = svc.summary(id).edits;
    const changed = svc.copyPattern(id, "Synth 1", 1, "Synth 2", 4);
    expect(changed.length).toBeGreaterThan(0);
    expect(svc.summary(id).edits).toBe(edits + 1);
    const to = svc.getPattern(id, "Synth 2", 4);
    expect(to.steps).toEqual(svc.getPattern(id, "Synth 1", 1).steps);
    expect(to.settings).toEqual({ firstStep: 1, lastStep: 8, syncRate: "1/8", direction: "reverse" });
    expect(svc.getAutomation(id, "Synth 2", 4).lanes.map((l) => [l.lane, l.points[6]])).toEqual([[2, 77]]);
    expect(svc.undo(id)).toBe(true);
    expect(svc.getPattern(id, "Synth 2", 4).steps).toEqual([]);
  });

  it("refuses a copy between kinds of track, or onto itself", () => {
    const { svc, id } = fixture();
    expect(() => svc.copyPattern(id, "Synth 1", 1, "MIDI 1", 1)).toThrow(/only be copied to Synth 1 or 2, not MIDI 1/);
    expect(() => svc.copyPattern(id, "Drum 1", 1, "Synth 1", 2)).toThrow(/Drum 1–4/);
    expect(() => svc.copyPattern(id, "Synth 1", 1, "Synth 1", 1)).toThrow(/already itself/);
  });

  it("clears a pattern, keeping its settings, as one undoable edit", () => {
    const { svc, id } = fixture();
    svc.clearPattern(id, "Synth 1", 1);
    expect(svc.getPattern(id, "Synth 1", 1).steps).toEqual([]);
    expect(svc.getPattern(id, "Synth 1", 1).settings.lastStep).toBe(8);
    expect(svc.getAutomation(id, "Synth 1", 1).lanes).toEqual([]);
    svc.undo(id);
    expect(svc.getPattern(id, "Synth 1", 1).steps[0]).toMatchObject({ step: 3, probability: 4 });
    // Clearing an empty pattern changes nothing and adds no undo step.
    const edits = svc.summary(id).edits;
    expect(svc.clearPattern(id, "Drum 3", 5)).toEqual([]);
    expect(svc.summary(id).edits).toBe(edits);
  });

  it("duplicates into the next empty pattern, wrapping round, or into a chosen one", () => {
    const { svc, id } = fixture();
    expect(svc.nextEmptyPattern(id, "Synth 1", 1)).toBe(2);
    expect(svc.duplicatePattern(id, "Synth 1", 1).pattern).toBe(2);
    expect(svc.getPattern(id, "Synth 1", 2).steps).toEqual(svc.getPattern(id, "Synth 1", 1).steps);
    // Automation alone makes a pattern used: put a point on 3, so the next copy skips it.
    svc.setAutomation(id, "Synth 1", 3, 1, [{ step: 1, value: 1 }]);
    expect(svc.duplicatePattern(id, "Synth 1", 1).pattern).toBe(4);
    expect(svc.duplicatePattern(id, "Synth 1", 1, 8).pattern).toBe(8);
    expect(svc.nextEmptyPattern(id, "Synth 1", 8)).toBe(5);
    for (const n of [5, 6, 7]) svc.duplicatePattern(id, "Synth 1", 1, n);
    expect(svc.nextEmptyPattern(id, "Synth 1", 1)).toBeNull();
    expect(() => svc.duplicatePattern(id, "Synth 1", 1)).toThrow(/no empty pattern/);
  });

  it("is served to the window and the MCP link, and refreshes the window after an edit", async () => {
    const { svc, id } = fixture();
    for (const m of ["clearPattern", "copyPattern", "duplicatePattern", "nextEmptyPattern"]) expect(SERVICE_METHODS).toContain(m);
    for (const m of ["clearPattern", "copyPattern", "duplicatePattern"]) expect(EDIT_METHODS.has(m)).toBe(true);
    expect(EDIT_METHODS.has("nextEmptyPattern")).toBe(false);
    const r = await dispatch(svc, "copyPattern", [id, "Synth 1", 1, "MIDI 2", 1]);
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/not MIDI 2/) });
  });
});
