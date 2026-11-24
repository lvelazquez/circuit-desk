import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as N from "@circuit-desk/ncs";
import { blankProject } from "../../ncs/src/testing.ts";
import { ProjectService } from "./service.ts";

function fixture(edit: (b: Uint8Array) => void = () => {}) {
  const root = mkdtempSync(join(tmpdir(), "cd-record-"));
  mkdirSync(join(root, "Sessions"));
  const b = blankProject("Rec");
  edit(b);
  writeFileSync(join(root, "Sessions", "00_Rec.ncs"), b);
  const svc = new ProjectService({ library: root, copies: join(root, "Copies"), exports: join(root, "Exports"), socket: join(root, "s") });
  return { svc, id: svc.openProject(join(root, "Sessions", "00_Rec.ncs")).id };
}

const lane = (at: number, v: number): (number | null)[] => Array.from({ length: N.LANE }, (_, k) => (k === at ? v : null));

describe("recordTake", () => {
  it("writes notes and lanes as one undoable edit", () => {
    const { svc, id } = fixture();
    svc.recordTake(id, "Synth 1", 2, { steps: [{ step: 3, notes: [{ note: 60, velocity: 90, gate: 4, micro: 2 }] }], lanes: [{ lane: 1, points: lane(12, 64) }] });
    expect(svc.getPattern(id, "Synth 1", 2).steps).toEqual([{ step: 3, probability: expect.any(Number), notes: [{ note: 60, velocity: 90, gate: 4, micro: 2 }] }]);
    expect(svc.getAutomation(id, "Synth 1", 2).lanes[0]!.points[12]).toBe(64);
    expect(svc.summary(id).edits).toBe(1);
    svc.undo(id);
    expect(svc.getPattern(id, "Synth 1", 2).steps).toEqual([]);
    expect(svc.getAutomation(id, "Synth 1", 2).lanes).toEqual([]);
  });
  it("refuses drum tracks and values the format cannot hold", () => {
    const { svc, id } = fixture();
    expect(() => svc.recordTake(id, "Drum 1" as "Synth 1", 1, { steps: [] })).toThrow(/drum track/);
    expect(() => svc.recordTake(id, "Synth 1", 1, { steps: [{ step: 1, notes: [{ note: 60, velocity: 90, gate: 97, micro: 0 }] }] })).toThrow(/gate/);
    expect(() => svc.recordTake(id, "Synth 1", 1, { steps: [{ step: 1, notes: [{ note: 60, velocity: 90, gate: 6, micro: 6 }] }] })).toThrow(/micro/);
    expect(() => svc.recordTake(id, "Synth 1", 1, { steps: [{ step: 1, notes: Array.from({ length: 7 }, (_, k) => ({ note: 60 + k, velocity: 90, gate: 6, micro: 0 })) }] })).toThrow(/at most 6/);
    expect(svc.summary(id).edits).toBe(0);
  });
});

describe("capturePattern", () => {
  it("fills the next empty pattern after the current one, sets its length, as one edit", () => {
    const { svc, id } = fixture((b) => { const o = N.notePatternOffset(0, 1); b[o] = 1; b[o + 4] = 48; b[o + 5] = 6; b[o + 7] = 100; }); // pattern 2 used
    const r = svc.capturePattern(id, "Synth 1", 1, 16, { steps: [{ step: 1, notes: [{ note: 60, velocity: 100, gate: 6, micro: 0 }] }] });
    expect(r.pattern).toBe(3);
    expect(svc.getPattern(id, "Synth 1", 3).settings).toMatchObject({ firstStep: 1, lastStep: 16 });
    expect(svc.summary(id).edits).toBe(1);
    const r2 = svc.capturePattern(id, "Synth 1", 8, 32, { steps: [{ step: 20, notes: [{ note: 62, velocity: 100, gate: 6, micro: 0 }] }] });
    expect(r2.pattern).toBe(1); // wraps round
    expect(svc.getPattern(id, "Synth 1", 1).settings.lastStep).toBe(32);
  });
  it("a pattern with only automation is not empty; with none free it says so", () => {
    const { svc, id } = fixture((b) => {
      for (let k = 0; k < 8; k++) b[N.notePatternOffset(2, k) + N.LANE0] = 10;
    });
    expect(() => svc.capturePattern(id, "MIDI 1", 1, 16, { steps: [] })).toThrow(/no empty pattern/);
  });
});
