import { describe, expect, it } from "vitest";
import { DEFAULT_MIDI_SOUNDS, midiPatches, parseMidiSounds } from "./midiSounds.ts";

describe("MIDI 1 / 2 preview sounds", () => {
  it("keeps a stored choice and falls back per track", () => {
    expect(parseMidiSounds('["pad","pluck"]')).toEqual(["pad", "pluck"]);
    expect(parseMidiSounds(null)).toEqual(DEFAULT_MIDI_SOUNDS);
    expect(parseMidiSounds("not json")).toEqual(DEFAULT_MIDI_SOUNDS);
    expect(parseMidiSounds('["gone","lead"]')).toEqual(["keys", "lead"]);
  });

  it("gives a patch for each track", () => {
    const [a, b] = midiPatches(["lead", "pad"]);
    expect([a.length, b.length]).toEqual([340, 340]);
    expect(a).not.toEqual(b);
  });
});
