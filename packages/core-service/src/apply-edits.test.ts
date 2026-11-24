import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { blankProject } from "../../ncs/src/testing.ts";
import { ProjectService } from "./service.ts";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "cd-apply-"));
  mkdirSync(join(root, "Sessions"));
  writeFileSync(join(root, "Sessions", "00_A.ncs"), blankProject("A"));
  const svc = new ProjectService({ library: root, copies: join(root, "Copies"), exports: join(root, "Exports"), socket: join(root, "s") });
  return { svc, id: svc.openProject(join(root, "Sessions", "00_A.ncs")).id };
}

const note = (n: number) => ({ note: n, velocity: 100, gate: 6, micro: 0 });

describe("applyEdits", () => {
  it("applies note and drum edits on several tracks as one undo entry", () => {
    const { svc, id } = fixture();
    svc.applyEdits(id, [
      { kind: "notes", track: "Synth 1", pattern: 1, steps: [{ step: 2, notes: [note(60)] }] },
      { kind: "drums", drum: "Drum 1", pattern: 1, steps: [{ step: 1, velocity: 100, microSteps: [1, 4] }] },
      { kind: "drums", drum: "Drum 2", pattern: 3, steps: [{ step: 5, velocity: 90, probability: 4 }] },
    ]);
    expect(svc.getPattern(id, "Synth 1", 1).steps).toHaveLength(1);
    expect(svc.getPattern(id, "Drum 1", 1).steps).toEqual([expect.objectContaining({ step: 1, velocity: 100, microSteps: [1, 4] })]);
    expect(svc.getPattern(id, "Drum 2", 3).steps).toEqual([expect.objectContaining({ step: 5, velocity: 90, probability: 4 })]);
    expect(svc.summary(id).edits).toBe(1);
    svc.undo(id);
    expect(svc.getPattern(id, "Synth 1", 1).steps).toEqual([]);
    expect(svc.getPattern(id, "Drum 1", 1).steps).toEqual([]);
    expect(svc.getPattern(id, "Drum 2", 3).steps).toEqual([]);
  });

  it("clears a drum step written with velocity 0 completely, so a moved hit leaves nothing behind", () => {
    const { svc, id } = fixture();
    svc.applyEdits(id, [{ kind: "drums", drum: "Drum 1", pattern: 1, steps: [{ step: 1, velocity: 100, microSteps: [2, 3], probability: 2, sampleFlip: 5 }] }]);
    expect(svc.getPattern(id, "Drum 1", 1).steps[0]).toMatchObject({ microSteps: [2, 3], probability: 2, sampleFlip: 5 });
    svc.applyEdits(id, [{ kind: "drums", drum: "Drum 1", pattern: 1, steps: [{ step: 1, velocity: 0 }, { step: 3, velocity: 80 }] }]);
    expect(svc.getPattern(id, "Drum 1", 1).steps).toEqual([expect.objectContaining({ step: 3, velocity: 80, probability: 7, sampleFlip: null, microSteps: [1] })]);
  });

  it("writes nothing when any edit is refused", () => {
    const { svc, id } = fixture();
    expect(() => svc.applyEdits(id, [
      { kind: "notes", track: "Synth 1", pattern: 1, steps: [{ step: 1, notes: [note(60)] }] },
      { kind: "notes", track: "Synth 1", pattern: 1, steps: [{ step: 2, notes: Array.from({ length: 7 }, (_, k) => note(50 + k)) }] },
    ])).toThrow(/at most 6/);
    expect(() => svc.applyEdits(id, [{ kind: "drums", drum: "Synth 1" as "Drum 1", pattern: 1, steps: [] }])).toThrow(/note track/);
    expect(() => svc.applyEdits(id, [])).toThrow(/at least one/);
    expect(svc.getPattern(id, "Synth 1", 1).steps).toEqual([]);
    expect(svc.summary(id).edits).toBe(0);
  });
});
