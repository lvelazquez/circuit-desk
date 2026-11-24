import { describe, expect, it } from "vitest";
import * as N from "@circuit-desk/ncs";
import { arrange } from "@circuit-desk/export";
import { blankProject } from "../../ncs/src/testing.ts";
import { capture, ccLane, coveredSteps, InputBuffer, LANE_POINTS, mergeLanes, mergeTake, playedCcs, playedNotes, quantise, type MidiIn, type Played, type StepNote } from "./record.ts";
import { trackPosition } from "./schedule.ts";

const on = (at: number, pitch: number, vel = 100, ch = 0): MidiIn => ({ at, bytes: [0x90 | ch, pitch, vel] });
const off = (at: number, pitch: number, ch = 0): MidiIn => ({ at, bytes: [0x80 | ch, pitch, 0] });
const note = (pitch: number, start: number, end: number, velocity = 100): Played => ({ pitch, start, end, velocity });
const empty = (length = 16): StepNote[][] => Array.from({ length }, () => []);
const take = (notes: Played[], o: { length?: number; existing?: StepNote[][]; mode?: "replace" | "overdub"; from?: number; to?: number; root?: number } = {}) =>
  mergeTake({ length: o.length ?? 16, existing: o.existing ?? empty(o.length ?? 16), notes, mode: o.mode ?? "overdub", span: { from: o.from ?? 0, to: o.to ?? (o.length ?? 16) }, ...(o.root !== undefined ? { root: o.root } : {}) });

describe("playedNotes", () => {
  it("pairs note-ons with note-offs, and a note-on at velocity 0 ends a note", () => {
    expect(playedNotes([on(0, 60), on(1, 64), off(2, 60), { at: 3, bytes: [0x90, 64, 0] }], 10)).toEqual([note(60, 0, 2), note(64, 1, 3)]);
  });
  it("ends notes still held at the end, and a repeated note-on ends the first", () => {
    expect(playedNotes([on(0, 60, 90), on(1, 60, 80)], 5)).toEqual([note(60, 0, 1, 90), note(60, 1, 5, 80)]);
  });
  it("ignores a note-off with no note-on and other messages", () => {
    expect(playedNotes([off(1, 60), { at: 1, bytes: [0xb0, 1, 2] }, { at: 2, bytes: [0xf8] }], 4)).toEqual([]);
  });
  it("sorts events by time first", () => {
    expect(playedNotes([off(2, 60), on(0, 60)], 4)).toEqual([note(60, 0, 2)]);
  });
});

describe("quantise", () => {
  it("snaps the start to the nearest sixth of a step, as step and micro-step offset", () => {
    expect(quantise(note(60, 2, 3), 16)).toEqual({ step: 2, micro: 0, gate: 6, clamped: false });
    expect(quantise(note(60, 2.5, 3), 16)).toEqual({ step: 2, micro: 3, gate: 3, clamped: false });
    expect(quantise(note(60, 2.9, 4), 16)).toEqual({ step: 2, micro: 5, gate: 7, clamped: false }); // 17.4 → 17 sixths; end 24
    expect(quantise(note(60, 2.95, 4), 16)).toEqual({ step: 3, micro: 0, gate: 6, clamped: false }); // 17.7 → step 3
  });
  it("wraps at the pattern's end, also a note that rounds onto the step after the last", () => {
    expect(quantise(note(60, 17.5, 18), 16)).toMatchObject({ step: 1, micro: 3 });
    expect(quantise(note(60, 15.95, 16.5), 16)).toMatchObject({ step: 0, micro: 0, gate: 3 });
    expect(quantise(note(60, -0.5, 0), 8)).toMatchObject({ step: 7, micro: 3 });
  });
  it("keeps the gate in 1–96 sixths", () => {
    expect(quantise(note(60, 0, 0.01), 16).gate).toBe(1);
    expect(quantise(note(60, 0, 0), 16).gate).toBe(1);
    expect(quantise(note(60, 0, 16), 16)).toMatchObject({ gate: 96, clamped: false });
    expect(quantise(note(60, 0, 20), 16)).toMatchObject({ gate: 96, clamped: true });
  });
});

describe("coveredSteps", () => {
  it("counts the steps whose start the take passed", () => {
    expect([...coveredSteps(0, 4, 16)]).toEqual([0, 1, 2, 3]);
    expect([...coveredSteps(2.5, 5.2, 16)]).toEqual([3, 4, 5]);
  });
  it("wraps, and is every step once the take passed a whole pattern", () => {
    expect([...coveredSteps(14, 18, 16)].sort((a, b) => a - b)).toEqual([0, 1, 14, 15]);
    expect(coveredSteps(3, 40, 16).size).toBe(16);
  });
});

describe("mergeTake", () => {
  it("writes notes with velocity, gate and micro-step offset", () => {
    const r = take([note(60, 0, 1, 90), note(64, 4.5, 6, 127)]);
    expect(r.steps[0]).toEqual([{ note: 60, velocity: 90, gate: 6, micro: 0 }]);
    expect(r.steps[4]).toEqual([{ note: 64, velocity: 127, gate: 9, micro: 3 }]);
    expect(r).toMatchObject({ changed: [0, 4], written: 2, overflow: [], clamped: 0 });
  });
  it("stores pitches less the scale root, and leaves out those that fall outside 0–127", () => {
    const r = take([note(62, 0, 1), note(1, 1, 2)], { root: 2 });
    expect(r.steps[0]![0]!.note).toBe(60);
    expect(r).toMatchObject({ written: 1, outOfRange: 1 });
  });
  it("overdub keeps the notes the pattern has and adds the take's", () => {
    const existing = empty(); existing[0] = [{ note: 48, velocity: 80, gate: 6, micro: 0 }];
    const r = take([note(60, 0, 1)], { existing });
    expect(r.steps[0]!.map((n) => n.note)).toEqual([48, 60]);
  });
  it("the same pitch on a step replaces the note there instead of doubling it", () => {
    const existing = empty(); existing[0] = [{ note: 60, velocity: 80, gate: 6, micro: 0 }];
    const r = take([note(60, 0.1, 0.5, 110)], { existing });
    expect(r.steps[0]).toEqual([{ note: 60, velocity: 110, gate: 2, micro: 1 }]);
  });
  it("a take that loops twice keeps the later note on a step", () => {
    const r = take([note(60, 2, 3, 50), note(60, 18, 19, 120)]);
    expect(r.steps[2]).toEqual([{ note: 60, velocity: 120, gate: 6, micro: 0 }]);
    expect(r.written).toBe(2);
  });
  it("replace empties the steps the take passed over, and keeps the rest", () => {
    const existing = empty();
    existing[1] = [{ note: 48, velocity: 80, gate: 6, micro: 0 }];
    existing[9] = [{ note: 50, velocity: 80, gate: 6, micro: 0 }];
    const r = take([note(60, 2, 3)], { existing, mode: "replace", from: 0, to: 8 });
    expect(r.steps[1]).toEqual([]);
    expect(r.steps[9]!.map((n) => n.note)).toEqual([50]);
    expect(r.changed).toEqual([1, 2]);
  });
  it("replace over a whole pass empties the pattern, wrapping from where it started", () => {
    const existing = empty(); existing[3] = [{ note: 48, velocity: 80, gate: 6, micro: 0 }];
    expect(take([], { existing, mode: "replace", from: 10, to: 26 }).steps[3]).toEqual([]);
    expect(take([], { existing, mode: "replace", from: 10, to: 18 }).steps[3]!.length).toBe(1);
  });
  it("holds 6 notes a step and reports the ones that do not fit, never dropping them silently", () => {
    const chord = [60, 62, 64, 65, 67, 69, 71, 72].map((p, i) => note(p, 3 + i * 0.01, 4));
    const r = take(chord);
    expect(r.steps[3]!.map((n) => n.note)).toEqual([60, 62, 64, 65, 67, 69]);
    expect(r.overflow).toEqual([{ step: 3, note: 71 }, { step: 3, note: 72 }]);
    expect(r.written).toBe(6);
  });
  it("overflow counts the notes the step already holds in overdub", () => {
    const existing = empty(); existing[0] = [40, 41, 42, 43, 44].map((n) => ({ note: n, velocity: 80, gate: 6, micro: 0 }));
    const r = take([note(60, 0, 1), note(61, 0, 1)], { existing });
    expect(r.steps[0]!.length).toBe(6);
    expect(r.overflow).toEqual([{ step: 0, note: 61 }]);
  });
  it("wraps notes played past the pattern's end into its start", () => {
    const r = take([note(60, 8.5, 9)], { length: 8 });
    expect(r.steps[0]).toEqual([{ note: 60, velocity: 100, gate: 3, micro: 3 }]);
  });
  it("reports gates clamped to 96 sixths", () => {
    expect(take([note(60, 0, 30)], { length: 32 }).clamped).toBe(1);
  });
  it("refuses a pattern length outside 1–32", () => {
    expect(() => take([], { length: 33 })).toThrow(RangeError);
  });
});

describe("automation", () => {
  it("knows the CCs that map to lanes, and nothing else", () => {
    expect(ccLane(0, 0, 80)).toBe(0);
    expect(ccLane(1, 5, 87)).toBe(7);
    expect(ccLane(0, 15, 12)).toBe(8);   // Synth 1 level on the project channel
    expect(ccLane(0, 0, 12)).toBeNull(); // not on another channel
    expect(ccLane(1, 15, 14)).toBe(8);   // Synth 2 level
    expect(ccLane(0, 15, 88)).toBe(9);   // reverb send
    expect(ccLane(0, 15, 111)).toBe(10); // delay send
    expect(ccLane(0, 15, 117)).toBe(11); // pan
    expect(ccLane(2, 3, 74)).toBe(7);    // MIDI 1 knob 8, default template
    expect(ccLane(3, 0, 1)).toBe(0);
    expect(ccLane(2, 0, 80)).toBeNull();
    expect(ccLane(0, 0, 7)).toBeNull();
    expect(ccLane(4, 9, 14)).toBeNull(); // drums are not recorded
  });
  it("keeps the mapped CCs only", () => {
    expect(playedCcs([{ at: 1, bytes: [0xb0, 81, 64] }, { at: 2, bytes: [0xb0, 7, 64] }, on(3, 60)], 0)).toEqual([{ at: 1, lane: 1, value: 64 }]);
  });
  it("writes each move at its step and sixth, by absolute step, wrapping; the last in a sixth wins", () => {
    const r = mergeLanes({ length: 8, firstStep: 4, existing: [], mode: "overdub", span: { from: 0, to: 8 },
      ccs: [{ at: 0, lane: 0, value: 10 }, { at: 1.5, lane: 0, value: 20 }, { at: 1.52, lane: 0, value: 30 }, { at: 9, lane: 2, value: 99 }] });
    expect(r.map((l) => l.lane)).toEqual([0, 2]);
    expect(r[0]!.points.length).toBe(LANE_POINTS);
    expect(r[0]!.points[24]).toBe(10);
    expect(r[0]!.points[24 + 9]).toBe(30);
    expect(r[1]!.points[(4 + 1) * 6]).toBe(99);
  });
  it("replace empties the passed-over part of a moved lane only; overdub keeps it", () => {
    const lane0 = Array.from({ length: LANE_POINTS }, () => 5 as number | null);
    const lane1 = Array.from({ length: LANE_POINTS }, () => 7 as number | null);
    const r = mergeLanes({ length: 16, firstStep: 0, existing: [lane0, lane1], mode: "replace", span: { from: 0, to: 4 }, ccs: [{ at: 1, lane: 0, value: 64 }] });
    expect(r.map((l) => l.lane)).toEqual([0]);
    expect(r[0]!.points.slice(0, 12)).toEqual([null, null, null, null, null, null, 64, null, null, null, null, null]);
    expect(r[0]!.points[24]).toBe(5);
    const o = mergeLanes({ length: 16, firstStep: 0, existing: [lane0], mode: "overdub", span: { from: 0, to: 4 }, ccs: [{ at: 1, lane: 0, value: 64 }] });
    expect(o[0]!.points.slice(5, 8)).toEqual([5, 64, 5]);
  });
  it("leaves out a lane that ends up as it was", () => {
    const lane0 = Array.from({ length: LANE_POINTS }, () => null as number | null); lane0[6] = 64;
    expect(mergeLanes({ length: 16, firstStep: 0, existing: [lane0], mode: "overdub", span: { from: 0, to: 4 }, ccs: [{ at: 1, lane: 0, value: 64 }] })).toEqual([]);
  });
});

describe("InputBuffer", () => {
  it("keeps the last events, none older than its age", () => {
    const b = new InputBuffer(3, 1000);
    for (let i = 0; i < 5; i++) b.push(on(i * 100, 60 + i));
    expect(b.events(500).map((e) => e.bytes[1])).toEqual([62, 63, 64]);
    expect(b.events(1350).map((e) => e.bytes[1])).toEqual([64]);
    b.clear();
    expect(b.size).toBe(0);
  });
});

describe("capture", () => {
  const stepMs = 125; // 120 BPM
  const hits = (steps: number[], t0 = 10_000, pitch = 60): MidiIn[] => steps.flatMap((s, i) => [on(t0 + s * stepMs, pitch + (i % 3)), off(t0 + (s + 0.5) * stepMs, pitch + (i % 3))]);

  it("is null when nothing was played", () => {
    expect(capture([], { now: 0, stepMs })).toBeNull();
    expect(capture([{ at: 1, bytes: [0xb0, 80, 1] }], { now: 2, stepMs })).toBeNull();
  });
  it("starts the pattern on the first note and infers 16 steps for a phrase within a bar", () => {
    const c = capture(hits([0, 4, 8, 12.5]), { now: 20_000, stepMs })!;
    expect(c.length).toBe(16);
    expect(c.notes.map((n) => n.start)).toEqual([0, 4, 8, 12.5]);
    expect(take(c.notes).steps[12]![0]).toMatchObject({ micro: 3, gate: 3 });
  });
  it("infers 32 steps for a two-bar phrase", () => {
    const c = capture(hits([0, 6, 17, 30]), { now: 20_000, stepMs })!;
    expect(c.length).toBe(32);
    expect(c.notes.map((n) => n.start)).toEqual([0, 6, 17, 30]);
  });
  it("a bar played twice is a 16-step pattern of the second", () => {
    const bar = [0, 4, 8, 12];
    const ev = [...hits(bar), ...hits(bar.map((s) => s + 16))];
    ev[ev.length - 2] = on(10_000 + 28 * stepMs, 60, 30); // same notes, softer: the later bar is kept
    const c = capture(ev, { now: 20_000, stepMs })!;
    expect(c.length).toBe(16);
    expect(c.notes.map((n) => n.start)).toEqual([0, 4, 8, 12]);
    expect(c.notes.at(-1)!.velocity).toBe(30);
  });
  it("keeps only the last bars: older notes are left out", () => {
    const c = capture(hits([0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44].map((s) => s), 10_000).map((e, i) => (i % 4 === 0 ? { ...e, bytes: [e.bytes[0]!, 70 + i, 100] } : e)), { now: 20_000, stepMs })!;
    expect(c.notes.length).toBeLessThanOrEqual(8);
    expect(Math.max(...c.notes.map((n) => n.start))).toBeLessThan(32);
  });
  it("only the last phrase: a bar of silence starts a new one", () => {
    const c = capture([...hits([0, 2, 4]), ...hits([0, 3], 10_000 + 30 * stepMs, 72)], { now: 20_000, stepMs })!;
    expect(c.notes.map((n) => n.pitch)).toEqual([72, 73]);
    expect(c.notes[0]!.start).toBe(0);
  });
  it("on a playing transport, starts on the bar line before the first note", () => {
    const origin = 1_000; // a bar line; bars are 2000 ms
    const c = capture(hits([5, 9], origin + 2 * 16 * stepMs), { now: 20_000, stepMs, barOrigin: origin })!;
    expect(c.length).toBe(16);
    expect(c.notes.map((n) => n.start)).toEqual([5, 9]);
  });
  it("a note held at capture time ends now", () => {
    const c = capture([on(10_000, 60)], { now: 10_000 + 3 * stepMs, stepMs })!;
    expect(c.notes[0]).toMatchObject({ start: 0, end: 3 });
  });
  it("brings the track's knob moves along, from where the pattern starts", () => {
    const ev = [...hits([0, 8]), { at: 10_000 + 2 * stepMs, bytes: [0xb0, 82, 99] }, { at: 5_000, bytes: [0xb0, 82, 1] }];
    const c = capture(ev, { now: 20_000, stepMs }, 0)!;
    expect(c.ccs).toEqual([{ at: 2, lane: 2, value: 99 }]);
  });
});

describe("trackPosition", () => {
  it("gives the pattern and the fractional step from its first step", () => {
    const b = blankProject();
    const o = N.notePatternOffset(0, 0);
    b[o] = 1; b[o + 4] = 60; b[o + 5] = 6; b[o + 7] = 100;
    const a = arrange(N.openProject(b));
    const p = trackPosition(a, a.ppq / 4 * 2.5, 0)!;
    expect(p).toMatchObject({ pattern: 1, firstStep: 1, length: 16 });
    expect(p.step).toBeCloseTo(2.5);
  });
});
