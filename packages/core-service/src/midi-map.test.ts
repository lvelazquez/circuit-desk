// The per-track MIDI map on exports and playback arrangements, in a temporary folder.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readSmf } from "../../export/src/smf-read.ts";
import { blankProject } from "../../ncs/src/testing.ts";
import { ProjectService } from "./service.ts";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "cd-midi-map-"));
  const paths = { library: join(root, "Card copy"), copies: join(root, "Copies"), exports: join(root, "Exports"), socket: join(root, "s") };
  mkdirSync(paths.library, { recursive: true });
  const src = join(paths.library, "Song.ncs");
  writeFileSync(src, blankProject("Song"));
  return { src, svc: new ProjectService(paths) };
}

describe("MIDI map on exports", () => {
  it("writes the user's channels and drum notes into the MIDI file; leaving one list out keeps the Circuit's", () => {
    const { svc, src } = setup();
    const { id } = svc.openProject(src);
    svc.setSteps(id, "Synth 2", 1, [{ step: 1, notes: [{ note: 64, velocity: 100, gate: 6, micro: 0 }] }]);
    svc.setDrumSteps(id, "Drum 2", 1, [{ step: 1, velocity: 100 }]);
    const notes = (midi?: { channels?: number[]; drumNotes?: number[] }) => readSmf(new Uint8Array(readFileSync(svc.exportMidi(id, { source: "current", ...(midi ? { midi } : {}) }).path))).notes.map((n) => [n.pitch, n.channel + 1]);
    expect(notes()).toEqual(expect.arrayContaining([[64, 2], [62, 10]]));
    expect(notes({ channels: [1, 7, 3, 4, 10, 11, 12, 13], drumNotes: [36, 38, 42, 46] })).toEqual(expect.arrayContaining([[64, 7], [38, 11]]));
    expect(notes({ channels: [1, 7, 3, 4, 10, 11, 12, 13] })).toEqual(expect.arrayContaining([[64, 7], [62, 11]]));
    expect(() => svc.exportMidi(id, { midi: { channels: [0, 1, 2, 3, 4, 5, 6, 7] } })).toThrow(/Synth 1: a MIDI channel is 1–16, got 0/);
    // The live target keeps the play-along set's channels whatever the map says.
    expect(svc.arrangement(id, { target: "live", midi: { channels: [5, 5, 5, 5, 5, 5, 5, 5] } }).tracks.map((t) => t.channel + 1)).toEqual([1, 2, 3, 4, 10, 11, 12, 13]);
    expect(svc.arrangement(id, { midi: { channels: [5, 5, 5, 5, 5, 5, 5, 5] } }).tracks.map((t) => t.channel + 1)).toEqual([5, 5, 5, 5, 5, 5, 5, 5]);
  });
});
