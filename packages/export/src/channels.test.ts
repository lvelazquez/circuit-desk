// Per-track MIDI channels and drum notes: the Circuit's by default, or the user's map.
import { describe, expect, it } from "vitest";
import * as N from "@circuit-desk/ncs";
import { blankProject } from "../../ncs/src/testing.ts";
import { arrange, checkMidiMap, DEFAULT_CHANNELS, DEFAULT_DRUM_NOTES } from "./arrange.ts";
import { readSmf } from "./smf-read.ts";
import { writeSmf } from "./smf.ts";

/** Synth 1 plays 60 and MIDI 2 plays 67 on step 1; Drum 1 and Drum 4 hit on step 1; Drum 1 has a pan point. */
function project(): N.Project {
  const b = blankProject("Channels");
  const note = (t: number, pitch: number): void => {
    const o = N.notePatternOffset(t, 0);
    b[o] = 1; b[o + 4] = pitch; b[o + 5] = 6; b[o + 6] = 0; b[o + 7] = 100;
  };
  note(0, 60); note(3, 67);
  b[N.drumPatternOffset(0, 0)] = 90; b[N.drumPatternOffset(3, 0)] = 90;
  b[N.drumPatternOffset(0, 0) + N.DLANE0 + 192 * 7] = 0; // Drum 1 lane 8 (pan), step 1
  return N.openProject(b);
}

describe("per-track MIDI channels", () => {
  it("defaults to the Circuit's: Synth 1–2 on 1–2, MIDI 1–2 on 3–4, drums on 10 at 60 62 64 65", () => {
    expect([...DEFAULT_CHANNELS].map((c) => c + 1)).toEqual([1, 2, 3, 4, 10, 10, 10, 10]);
    expect([...DEFAULT_DRUM_NOTES]).toEqual([60, 62, 64, 65]);
    const r = readSmf(writeSmf(arrange(project(), { source: "current" })));
    const by = (pitch: number) => r.notes.filter((n) => n.pitch === pitch).map((n) => n.channel);
    expect(by(60)).toEqual([0, 9]); // Synth 1, and Drum 1's note 60 on channel 10
    expect(by(67)).toEqual([3]);
    expect(by(65)).toEqual([9]);
  });

  it("writes each track on the channel and drum note the map gives", () => {
    const channels = [4, 5, 6, 7, 8, 9, 10, 15]; // 0-based: 5, 6, 7, 8, 9, 10, 11, 16
    const a = arrange(project(), { source: "current", channels, drumNotes: [36, 38, 42, 46] });
    expect(a.tracks.map((t) => t.channel)).toEqual(channels);
    const r = readSmf(writeSmf(a));
    const on = (pitch: number) => r.notes.filter((n) => n.pitch === pitch).map((n) => n.channel);
    expect(on(60)).toEqual([4]);
    expect(on(67)).toEqual([7]);
    expect(on(36)).toEqual([8]);
    expect(on(46)).toEqual([15]);
    expect(r.notes.some((n) => n.pitch === 65)).toBe(false);
    // Drum knob CCs follow the drum track's channel.
    expect(r.ccs.find((c) => c.cc === 77)?.channel).toBe(8);
  });

  it("refuses a channel or a drum note out of range, or the wrong number of them", () => {
    expect(() => checkMidiMap([0, 1, 2, 3, 9, 9, 9, 16], DEFAULT_DRUM_NOTES)).toThrow(/Drum 4: a MIDI channel is 1–16, got 17/);
    expect(() => checkMidiMap([0, 1, 2], DEFAULT_DRUM_NOTES)).toThrow(/one per track/);
    expect(() => checkMidiMap(DEFAULT_CHANNELS, [60, 62, 64, 128])).toThrow(/Drum 4: a drum note is 0–127/);
    expect(() => arrange(project(), { channels: [0, 0, 0, 0, 0, 0, 0, 0.5] })).toThrow(RangeError);
  });
});
