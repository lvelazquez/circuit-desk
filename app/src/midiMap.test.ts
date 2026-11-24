import { describe, expect, it } from "vitest";
import { DEFAULT_CHANNELS, DEFAULT_DRUM_NOTES } from "@circuit-desk/export";
import { CIRCUIT_MAP, parseMidiMap, sameMap, withChannel, withDrumNote } from "./midiMap.ts";

describe("MIDI map preference", () => {
  it("'For the Circuit' is the export's defaults (one source of truth, 1-based here)", () => {
    expect(CIRCUIT_MAP.channels).toEqual(DEFAULT_CHANNELS.map((c) => c + 1));
    expect(CIRCUIT_MAP.drumNotes).toEqual([...DEFAULT_DRUM_NOTES]);
  });

  it("reads a stored map, and falls back to the Circuit's for anything invalid", () => {
    const custom = { channels: [5, 6, 7, 8, 9, 11, 12, 16], drumNotes: [36, 38, 42, 46] };
    expect(parseMidiMap(JSON.stringify(custom))).toEqual(custom);
    for (const bad of [null, "", "{", "[]", JSON.stringify({ ...custom, channels: [0, 1, 2, 3, 4, 5, 6, 7] }), JSON.stringify({ ...custom, drumNotes: [1, 2, 3] }), JSON.stringify({ ...custom, channels: [1, 2, 3, 4, 5, 6, 7, 1.5] })]) {
      expect(sameMap(parseMidiMap(bad), CIRCUIT_MAP)).toBe(true);
    }
  });

  it("changes one track's channel or one drum's note", () => {
    const m = withDrumNote(withChannel(parseMidiMap(null), 4, 11), 0, 36);
    expect(m.channels).toEqual([1, 2, 3, 4, 11, 10, 10, 10]);
    expect(m.drumNotes).toEqual([36, 62, 64, 65]);
    expect(sameMap(m, CIRCUIT_MAP)).toBe(false);
  });
});
