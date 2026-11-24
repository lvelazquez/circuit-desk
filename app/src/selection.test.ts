import { describe, expect, it } from "vitest";
import type { DrumStepOut, NoteStepOut } from "@circuit-desk/core-service";
import {
  allNotes, copyHits, copyNotes, deleteHits, deleteNotes, duplicateHits, duplicateNotes, hitKey, hitsInRect, moveHits, moveNotes,
  noteKey, notesInRect, parseHitKey, parseNoteKey, pasteHits, pasteNotes, quantizeNotes, resizeNotes, setHitVelocity, setNoteVelocity,
  paintHits, toggleSixth, trimNotes, type DrumData, type Selection,
} from "./selection.ts";

const n = (note: number, micro = 0, gate = 6, velocity = 100) => ({ note, velocity, gate, micro });
const step = (s: number, ...notes: ReturnType<typeof n>[]): NoteStepOut => ({ step: s, probability: 7, notes });
const hit = (s: number, microSteps = [1], velocity = 100): DrumStepOut => ({ step: s, velocity, probability: 7, sampleFlip: null, microSteps });
const ORDER = ["Drum 1", "Drum 2", "Drum 3", "Drum 4"];
const drums = (d: Record<string, DrumStepOut[]>): DrumData => new Map(ORDER.map((k) => [k, d[k] ?? []]));
const sel = (...k: string[]): Selection => new Set(k);

describe("keys", () => {
  it("round-trip", () => {
    expect(parseNoteKey(noteKey(5, 60))).toEqual({ step: 5, note: 60 });
    expect(parseHitKey(hitKey("Drum 2", 17))).toEqual({ drum: "Drum 2", step: 17 });
    expect(parseNoteKey("x")).toBeNull();
  });
});

describe("moveNotes", () => {
  const data = [step(1, n(60), n(64)), step(3, n(65, 2, 12))];
  it("moves in time and pitch, keeping micro, and returns the new selection", () => {
    const r = moveNotes(data, sel(noteKey(1, 60)), 12, 2);
    expect(r.refused).toEqual([]);
    expect(r.steps).toEqual([{ step: 1, notes: [n(64)] }, { step: 3, notes: [n(65, 2, 12), n(62)] }]);
    expect([...r.selection]).toEqual([noteKey(3, 62)]);
  });
  it("carries a micro-step past the end of a step into the next one", () => {
    const r = moveNotes([step(2, n(60, 5))], sel(noteKey(2, 60)), 1, 0);
    expect(r.steps).toEqual([{ step: 2, notes: [] }, { step: 3, notes: [n(60, 0)] }]);
  });
  it("carries backwards too, and keeps a note on the same step when it only changes micro", () => {
    expect(moveNotes([step(3, n(60, 0))], sel(noteKey(3, 60)), -1, 0).steps).toEqual([{ step: 2, notes: [n(60, 5)] }, { step: 3, notes: [] }]);
    expect(moveNotes([step(3, n(60, 0))], sel(noteKey(3, 60)), 2, 0).steps).toEqual([{ step: 3, notes: [n(60, 2)] }]);
  });
  it("moves a group by the same amount", () => {
    const r = moveNotes([step(1, n(60)), step(2, n(62))], sel(noteKey(1, 60), noteKey(2, 62)), 6, 0);
    expect(r.steps.map((s) => s.step)).toEqual([1, 2, 3]);
    expect(r.steps.find((s) => s.step === 3)!.notes).toEqual([n(62)]);
    expect(r.steps.find((s) => s.step === 2)!.notes).toEqual([n(60)]);
  });
  it("refuses the 33rd step, below step 1, and pitches outside 0–127, and says what", () => {
    expect(moveNotes([step(32, n(60))], sel(noteKey(32, 60)), 6, 0).refused[0]).toMatch(/fall off the pattern/);
    expect(moveNotes([step(1, n(60))], sel(noteKey(1, 60)), -1, 0).refused[0]).toMatch(/fall off the pattern/);
    expect(moveNotes([step(1, n(127))], sel(noteKey(1, 127)), 0, 1).refused[0]).toMatch(/outside 0–127/);
  });
  it("refuses a 7th note on a step and a pitch already on it", () => {
    const full = step(2, n(50), n(51), n(52), n(53), n(54), n(55));
    expect(moveNotes([step(1, n(60)), full], sel(noteKey(1, 60)), 6, 0).refused[0]).toMatch(/already holds 6 notes/);
    expect(moveNotes([step(1, n(60)), step(2, n(60))], sel(noteKey(1, 60)), 6, 0).refused[0]).toMatch(/is already on step 2/);
  });
  it("allows moving onto steps vacated by the same selection", () => {
    const r = moveNotes([step(1, n(60)), step(2, n(60))], sel(noteKey(1, 60), noteKey(2, 60)), 6, 0);
    expect(r.refused).toEqual([]);
    // step 2 ends up as it began (the same note moves in as moves out), so only steps 1 and 3 are written
    expect(r.steps).toEqual([{ step: 1, notes: [] }, { step: 3, notes: [n(60)] }]);
  });
});

describe("edit the selection in place", () => {
  const data = [step(1, n(60, 0, 6, 80), n(64, 0, 12, 100)), step(2, n(60, 3, 3, 40))];
  it("resizes every selected gate by the same amount, within 1–96", () => {
    const r = resizeNotes(data, allNotes(data), -5);
    expect(r.steps.find((s) => s.step === 1)!.notes.map((x) => x.gate).sort()).toEqual([1, 7]);
    expect(resizeNotes([step(1, n(60, 0, 90))], sel(noteKey(1, 60)), 20).steps[0]!.notes[0]!.gate).toBe(96);
  });
  it("trims the start and keeps the end", () => {
    const r = trimNotes([step(2, n(60, 0, 12))], sel(noteKey(2, 60)), 3);
    expect(r.steps).toEqual([{ step: 2, notes: [n(60, 3, 9)] }]);
    const back = trimNotes([step(2, n(60, 0, 12))], sel(noteKey(2, 60)), -2);
    expect(back.steps).toEqual([{ step: 1, notes: [n(60, 4, 14)] }, { step: 2, notes: [] }]);
  });
  it("never trims a note shorter than one sixth or before the pattern start", () => {
    expect(trimNotes([step(2, n(60, 0, 4))], sel(noteKey(2, 60)), 20).steps[0]!.notes[0]).toMatchObject({ micro: 3, gate: 1 });
    expect(trimNotes([step(1, n(60, 1, 4))], sel(noteKey(1, 60)), -9).steps[0]!.notes[0]).toMatchObject({ micro: 0, gate: 5 });
  });
  it("sets, shifts and ramps velocity within 1–127", () => {
    const all = allNotes(data);
    expect(setNoteVelocity(data, all, 64).steps.every((s) => s.notes.every((x) => x.velocity === 64))).toBe(true);
    const up = setNoteVelocity([step(1, n(60, 0, 6, 120))], sel(noteKey(1, 60)), (v) => v + 30);
    expect(up.steps[0]!.notes[0]!.velocity).toBe(127);
    const ramp = setNoteVelocity([step(1, n(60)), step(2, n(60)), step(3, n(60))], allNotes([step(1, n(60)), step(2, n(60)), step(3, n(60))]), (_v, i, c) => 20 + (i * 100) / (c - 1));
    expect(ramp.steps.map((s) => s.notes[0]!.velocity)).toEqual([20, 70, 120]);
  });
  it("quantizes the start to the step", () => {
    expect(quantizeNotes([step(2, n(60, 4))], sel(noteKey(2, 60))).steps).toEqual([{ step: 2, notes: [n(60, 0)] }]);
  });
  it("writes nothing for a no-op", () => {
    expect(quantizeNotes([step(2, n(60, 0))], sel(noteKey(2, 60))).steps).toEqual([]);
    expect(resizeNotes(data, allNotes(data), 0).steps).toEqual([]);
  });
});

describe("delete, copy, paste, duplicate (notes)", () => {
  const data = [step(1, n(60, 0, 6), n(64, 3, 6)), step(2, n(62, 0, 12))];
  it("deletes the selection", () => {
    const r = deleteNotes(data, sel(noteKey(1, 64)));
    expect(r.steps).toEqual([{ step: 1, notes: [n(60, 0, 6)] }]);
    expect(r.selection.size).toBe(0);
  });
  it("copies relative to the first note and pastes anywhere, transposed", () => {
    const clip = copyNotes(data, allNotes(data))!;
    expect(clip.items.map((i) => i.pos)).toEqual([0, 3, 6]);
    expect(clip.span).toBe(18);
    const r = pasteNotes([], clip, 6 * 8, 2);
    expect(r.steps).toEqual([{ step: 9, notes: [n(62, 0, 6), n(66, 3, 6)] }, { step: 10, notes: [n(64, 0, 12)] }]);
    expect(r.selection).toEqual(sel(noteKey(9, 62), noteKey(9, 66), noteKey(10, 64)));
  });
  it("refuses a paste that would run off the 32 steps", () => {
    const clip = copyNotes(data, allNotes(data))!;
    expect(pasteNotes([], clip, 6 * 31, 0).refused.length).toBeGreaterThan(0);
  });
  it("returns null for an empty selection", () => { expect(copyNotes(data, sel())).toBeNull(); });
  it("duplicates right after the selection, one whole step past its length", () => {
    const r = duplicateNotes([step(1, n(60, 0, 6)), step(2, n(62, 0, 6))], allNotes([step(1, n(60)), step(2, n(62))]));
    expect(r.steps.map((s) => s.step)).toEqual([3, 4]);
  });
  it("refuses to paste a pitch on top of an existing one", () => {
    const clip = copyNotes([step(1, n(60))], sel(noteKey(1, 60)))!;
    expect(pasteNotes([step(5, n(60))], clip, 24).refused[0]).toMatch(/already on step 5/);
  });
});

describe("notesInRect", () => {
  const data = [step(1, n(60, 0, 6)), step(4, n(64, 3, 12)), step(9, n(72))];
  it("selects notes whose span touches the rectangle", () => {
    expect(notesInRect(data, { x0: 0, x1: 1, p0: 50, p1: 70 })).toEqual(sel(noteKey(1, 60)));
    expect(notesInRect(data, { x0: 4.2, x1: 4.3, p0: 64, p1: 64 })).toEqual(sel(noteKey(4, 64)));
    expect(notesInRect(data, { x0: 5.2, x1: 5.4, p0: 0, p1: 127 })).toEqual(sel(noteKey(4, 64)));
    expect(notesInRect(data, { x0: 5.6, x1: 6, p0: 0, p1: 127 }).size).toBe(0);
    expect(notesInRect(data, { x0: 1, x1: 3, p0: 0, p1: 127 }).size).toBe(0);
  });
});

describe("moveHits", () => {
  it("moves a hit in time and keeps its micro-steps", () => {
    const d = drums({ "Drum 1": [hit(1, [1, 4])] });
    const r = moveHits(d, ORDER, sel(hitKey("Drum 1", 1)), 12, 0);
    expect(r.edits).toEqual([{ drum: "Drum 1", steps: [{ step: 1, velocity: 0 }, expect.objectContaining({ step: 3, velocity: 100, microSteps: [1, 4] })] }]);
    expect([...r.selection]).toEqual([hitKey("Drum 1", 3)]);
  });
  it("rebuckets a hit whose sixths cross a step boundary", () => {
    const r = moveHits(drums({ "Drum 1": [hit(1, [1, 4])] }), ORDER, sel(hitKey("Drum 1", 1)), 3, 0);
    const steps = r.edits[0]!.steps;
    expect(steps).toContainEqual(expect.objectContaining({ step: 1, microSteps: [4] }));
    expect(steps).toContainEqual(expect.objectContaining({ step: 2, microSteps: [1] }));
  });
  it("moves between drums and writes both lanes as one result", () => {
    const r = moveHits(drums({ "Drum 1": [hit(5)] }), ORDER, sel(hitKey("Drum 1", 5)), 0, 2);
    expect(r.edits.map((e) => e.drum).sort()).toEqual(["Drum 1", "Drum 3"]);
    expect(r.selection).toEqual(sel(hitKey("Drum 3", 5)));
  });
  it("replaces a hit already on the target step and says so", () => {
    const d = drums({ "Drum 1": [hit(1, [1, 2], 90), hit(3, [5], 40)] });
    const r = moveHits(d, ORDER, sel(hitKey("Drum 1", 1)), 12, 0);
    expect(r.replaced).toEqual([hitKey("Drum 1", 3)]);
    expect(r.edits[0]!.steps.find((s) => s.step === 3)).toMatchObject({ velocity: 90, microSteps: [1, 2] });
  });
  it("refuses leaving the four lanes or the 32 steps", () => {
    expect(moveHits(drums({ "Drum 4": [hit(1)] }), ORDER, sel(hitKey("Drum 4", 1)), 0, 1).refused[0]).toMatch(/four drum lanes/);
    expect(moveHits(drums({ "Drum 1": [hit(32)] }), ORDER, sel(hitKey("Drum 1", 32)), 6, 0).refused[0]).toMatch(/fall off/);
  });
  it("lets a group move onto steps it vacates without calling them replaced", () => {
    const d = drums({ "Drum 1": [hit(1), hit(2)] });
    const r = moveHits(d, ORDER, sel(hitKey("Drum 1", 1), hitKey("Drum 1", 2)), 6, 0);
    expect(r.replaced).toEqual([]);
    expect(r.edits[0]!.steps.map((s) => [s.step, s.velocity])).toEqual([[1, 0], [2, 100], [3, 100]]);
  });
});

describe("hits: delete, velocity, copy, paste, duplicate, toggle, marquee", () => {
  const d = drums({ "Drum 1": [hit(1, [1, 4], 100), hit(5, [1], 80)], "Drum 2": [hit(1, [2], 60)] });
  const all = new Set([hitKey("Drum 1", 1), hitKey("Drum 1", 5), hitKey("Drum 2", 1)]);
  it("deletes with velocity 0", () => {
    expect(deleteHits(d, ORDER, sel(hitKey("Drum 1", 5))).edits).toEqual([{ drum: "Drum 1", steps: [{ step: 5, velocity: 0 }] }]);
  });
  it("sets velocity, clamped to 1–127, never to 0 (which would delete)", () => {
    expect(setHitVelocity(d, sel(hitKey("Drum 1", 5)), 0).edits[0]!.steps[0]!.velocity).toBe(1);
    expect(setHitVelocity(d, sel(hitKey("Drum 1", 5)), (v) => v + 99).edits[0]!.steps[0]!.velocity).toBe(127);
  });
  it("copies across lanes and pastes at another step and lane", () => {
    const clip = copyHits(d, ORDER, all)!;
    expect(clip.rows).toBe(2);
    const r = pasteHits(drums({}), ORDER, clip, 6 * 10, 2);
    expect(r.edits.map((e) => e.drum).sort()).toEqual(["Drum 3", "Drum 4"]);
    expect(r.edits.find((e) => e.drum === "Drum 3")!.steps).toContainEqual(expect.objectContaining({ step: 11, microSteps: [1, 4] }));
    expect(r.edits.find((e) => e.drum === "Drum 4")!.steps).toContainEqual(expect.objectContaining({ step: 11, microSteps: [2], velocity: 60 }));
  });
  it("refuses a paste that would leave the lanes", () => {
    expect(pasteHits(drums({}), ORDER, copyHits(d, ORDER, all)!, 0, 3).refused[0]).toMatch(/four drum lanes/);
  });
  it("duplicates right after the selection", () => {
    const r = duplicateHits(d, ORDER, sel(hitKey("Drum 1", 1)));
    expect(r.edits[0]!.steps).toEqual([expect.objectContaining({ step: 2, microSteps: [1, 4] })]);
  });
  it("toggles one sixth: adds, removes, and removes the hit when the last one goes", () => {
    expect(toggleSixth(undefined, 3, 2)).toEqual({ step: 3, velocity: 100, microSteps: [2] });
    expect(toggleSixth(hit(1, [1]), 1, 4)).toEqual({ step: 1, velocity: 100, microSteps: [1, 4] });
    expect(toggleSixth(hit(1, [1, 4]), 1, 1)).toEqual({ step: 1, velocity: 100, microSteps: [4] });
    expect(toggleSixth(hit(1, [4]), 1, 4)).toEqual({ step: 1, velocity: 0 });
  });
  it("finds hits by lit sixth inside a rectangle", () => {
    expect(hitsInRect(d, ORDER, { x0: 0, x1: 0.1, r0: 0, r1: 0 })).toEqual(sel(hitKey("Drum 1", 1)));
    expect(hitsInRect(d, ORDER, { x0: 0.4, x1: 0.6, r0: 0, r1: 3 })).toEqual(sel(hitKey("Drum 1", 1)));
    expect(hitsInRect(d, ORDER, { x0: 0.2, x1: 0.3, r0: 0, r1: 0 }).size).toBe(0);
    expect(hitsInRect(d, ORDER, { x0: 0, x1: 6, r0: 0, r1: 1 })).toEqual(all);
  });
});

describe("paintHits (the draw tool on drum lanes)", () => {
  const d = drums({ "Drum 1": [hit(2, [1, 4]), hit(5, [2])] });
  it("paints whole steps: new hits where there are none, existing ones left alone", () => {
    const e = paintHits(d, [{ drum: "Drum 1", step: 1, sixth: 3 }, { drum: "Drum 1", step: 2, sixth: 1 }, { drum: "Drum 2", step: 7, sixth: 6 }], false, false);
    expect(e).toEqual([
      { drum: "Drum 1", steps: [{ step: 1, velocity: 100, microSteps: [1] }] },
      { drum: "Drum 2", steps: [{ step: 7, velocity: 100, microSteps: [1] }] },
    ]);
  });
  it("paints single sixths: a new hit takes the sixths drawn, an existing hit gains them", () => {
    const e = paintHits(d, [{ drum: "Drum 1", step: 3, sixth: 2 }, { drum: "Drum 1", step: 3, sixth: 5 }, { drum: "Drum 1", step: 2, sixth: 2 }, { drum: "Drum 1", step: 2, sixth: 4 }], false, true);
    expect(e).toEqual([{ drum: "Drum 1", steps: [{ step: 2, velocity: 100, microSteps: [1, 2, 4] }, { step: 3, velocity: 100, microSteps: [2, 5] }] }]);
  });
  it("erases whole steps, or single sixths with the last one removing the hit", () => {
    expect(paintHits(d, [{ drum: "Drum 1", step: 2, sixth: 1 }], true, false)).toEqual([{ drum: "Drum 1", steps: [{ step: 2, velocity: 0 }] }]);
    expect(paintHits(d, [{ drum: "Drum 1", step: 2, sixth: 4 }], true, true)).toEqual([{ drum: "Drum 1", steps: [{ step: 2, velocity: 100, microSteps: [1] }] }]);
    expect(paintHits(d, [{ drum: "Drum 1", step: 5, sixth: 2 }], true, true)).toEqual([{ drum: "Drum 1", steps: [{ step: 5, velocity: 0 }] }]);
  });
  it("returns nothing when the stroke changes nothing", () => {
    expect(paintHits(d, [{ drum: "Drum 1", step: 2, sixth: 1 }], false, true)).toEqual([]);
    expect(paintHits(d, [{ drum: "Drum 3", step: 1, sixth: 1 }], true, false)).toEqual([]);
  });
});
