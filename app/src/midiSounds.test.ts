import { describe, expect, it } from "vitest";
import { HACKS_PATCHES } from "@circuit-desk/patch/hacks";
import { DEFAULT_MIDI_SOUNDS, midiPatches, ownChoice, packSoundId, parseHacksChoices, parseMidiSounds, parsePackSound } from "./midiSounds.ts";

describe("MIDI 1 / 2 preview sounds", () => {
  it("keeps a stored choice and falls back per track", () => {
    expect(parseMidiSounds('["pad","pluck"]')).toEqual(["pad", "pluck"]);
    expect(parseMidiSounds(null)).toEqual(DEFAULT_MIDI_SOUNDS);
    expect(parseMidiSounds("not json")).toEqual(DEFAULT_MIDI_SOUNDS);
    expect(parseMidiSounds('["gone","lead"]')).toEqual(["keys", "lead"]);
  });

  it("keeps a pack patch by its place, and plays the default when it is missing", () => {
    expect(parseMidiSounds('["pack:3:7","pack:0:8"]')).toEqual(["pack:3:7", "bass"]);
    expect(parsePackSound(packSoundId(31, 0))).toEqual({ bank: 31, record: 0 });
    const patch = midiPatches(["lead", "pad"])[0];
    expect(midiPatches(["pack:0:0", "pack:0:1"], [patch, null])).toEqual([patch, midiPatches(["keys", "bass"])[1]]);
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
    expect(ownChoice(0, "project", null)).toMatchObject({ fromProject: false, name: "Classic Lead" });
    // Release builds have no 8-operator FM: such a choice falls back to the track's default.
    expect(ownChoice(0, "ch34", null)).toMatchObject({ name: "EPiano" });
    expect(ownChoice(0, "ch34", null, true)).toMatchObject({ name: "Classic Lead" });
    expect(ownChoice(1, "project", null)).toMatchObject({ name: "Ladder Bass" });
    expect(ownChoice(1, "ch02", record)).toMatchObject({ fromProject: false, name: "Acid Line" });
  });
});
