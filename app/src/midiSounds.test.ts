import { describe, expect, it } from "vitest";
import { HACKS_PATCHES } from "@circuit-desk/patch/hacks";
import { DEFAULT_MIDI_SOUNDS, midiPatches, ownChoice, parseHacksChoices, parseMidiSounds } from "./midiSounds.ts";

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

describe("MIDI 1 / 2 under CIRCUIT-HACKS", () => {
  const record = { pad: Array.from(HACKS_PATCHES[5]!.pad), fm8: null };

  it("defaults to the project's own synth, and falls back per track on unknown ids", () => {
    expect(parseHacksChoices(null)).toEqual(["project", "project"]);
    expect(parseHacksChoices('["ch02","nope"]')).toEqual(["ch02", "project"]);
  });

  it("plays the stored record when the project has one, else an example patch", () => {
    expect(ownChoice(0, "project", record)).toMatchObject({ fromProject: true });
    expect(ownChoice(0, "project", null)).toMatchObject({ fromProject: false, name: "EPiano" });
    expect(ownChoice(1, "project", null)).toMatchObject({ name: "Ladder Bass" });
    expect(ownChoice(1, "ch02", record)).toMatchObject({ fromProject: false, name: "Acid Line" });
  });
});
