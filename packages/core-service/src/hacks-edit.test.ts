// CIRCUIT-HACKS sequencer edits through the service: undoable, on the open copy only, and what the
// official firmware makes of them.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as N from "@circuit-desk/ncs";
import { blankProject } from "../../ncs/src/testing.ts";
import { ProjectService } from "./service.ts";

function open(): { svc: ProjectService; id: string; file: string; start: Uint8Array } {
  const root = mkdtempSync(join(tmpdir(), "cd-hacks-edit-"));
  const start = blankProject("Mods");
  start[N.notePatternOffset(0, 0)] = 1;
  start.set([60, 6, 0, 100], N.notePatternOffset(0, 0) + 4);
  start[N.drumPatternOffset(0, 0)] = 100;
  const file = join(root, "Mods.ncs");
  writeFileSync(file, start);
  const svc = new ProjectService({ library: root, copies: join(root, "c"), exports: join(root, "e"), socket: join(root, "s") });
  return { svc, id: svc.openProject(file).id, file, start };
}

describe("step mods", () => {
  it("writes, reads back, undoes, and leaves the opened file alone", () => {
    const { svc, id, file, start } = open();
    svc.setStepMods(id, "Synth 1", 1, 1, { frequency: 3, mutate: 2 });
    svc.setStepMods(id, "Drum 1", 1, 1, { dynamics: 6 });
    expect(svc.getSequencerMods(id, "Synth 1", 1).steps).toEqual([{ step: 1, frequency: 3, mutate: 2, dynamics: 0 }]);
    expect(svc.getSequencerMods(id, "Drum 1", 1).steps).toEqual([{ step: 1, frequency: 1, mutate: 0, dynamics: 6 }]);
    expect(svc.undo(id)).toBe(true);
    expect(svc.getSequencerMods(id, "Drum 1", 1).steps).toEqual([]);
    expect(svc.undo(id)).toBe(true);
    expect(svc.bytes(id)).toEqual(start);
    expect(new Uint8Array(readFileSync(file))).toEqual(start);
  });

  it("plays them with CIRCUIT-HACKS chosen, and only then", () => {
    const { svc, id } = open();
    svc.setStepMods(id, "Synth 1", 1, 1, { dynamics: 3 });
    const fxOf = () => svc.arrangement(id).tracks[0]!.notes[0]!.fx;
    expect(fxOf()).toBeUndefined();
    svc.setFirmware("circuit-hacks");
    expect(fxOf()?.dynamics).toEqual({ level: 3, factor: 1, rc: true });
  });

  it("reports a step without notes and an impossible value as errors", () => {
    const { svc, id } = open();
    expect(() => svc.setStepMods(id, "Synth 1", 1, 2, { frequency: 2 })).toThrow(/no notes/);
    expect(() => svc.setStepMods(id, "Drum 1", 1, 1, { mutate: 7 })).toThrow(/0–3/);
  });
});

describe("play order", () => {
  it("is written, undone, and turned off by choosing a direction only with CIRCUIT-HACKS", () => {
    const { svc, id, start } = open();
    svc.setPlayOrder(id, "Synth 1", 1, "fractal");
    expect(svc.getSequencerMods(id, "Synth 1", 1).playOrder).toBe("fractal");
    svc.setPatternSettings(id, "Synth 1", 1, { direction: "reverse" });     // official: byte 7 is not ours to touch
    expect(svc.getSequencerMods(id, "Synth 1", 1).playOrder).toBe("fractal");
    svc.setFirmware("circuit-hacks");
    svc.setPatternSettings(id, "Synth 1", 1, { direction: "ping-pong" });
    expect(svc.getSequencerMods(id, "Synth 1", 1).playOrder).toBe("off");
    while (svc.undo(id));
    expect(svc.bytes(id)).toEqual(start);
  });
});

describe("arpeggiator", () => {
  it("is set by name, read back and undone; drum tracks have none", () => {
    const { svc, id, start } = open();
    svc.setArpeggiator(id, "MIDI 1", 2, { on: true, rate: "1/8" });
    svc.setArpeggiator(id, "MIDI 1", 2, { groove: 3 });
    expect(svc.getSequencerMods(id, "MIDI 1", 2).arpeggiator).toEqual({ on: true, order: "up", rate: "1/8", spread: 0, octaveEvery: 0, groove: 3, reset: 0 });
    expect(svc.getSequencerMods(id, "Drum 1", 2).arpeggiator).toBeNull();
    expect(() => svc.setArpeggiator(id, "Drum 1" as never, 1, { on: true })).toThrow(/drum track/);
    while (svc.undo(id));
    expect(svc.bytes(id)).toEqual(start);
  });
});

describe("chain rules", () => {
  it("play in the arrangement once set with chain mode, and undo", () => {
    const { svc, id, start } = open();
    svc.setFirmware("circuit-hacks");
    svc.setChainRule(id, "Synth 1", 1, { times: 2, then: 3 });
    svc.setChainMode(id, true);
    svc.setSceneChainSettings(id, 2, { repeats: 3 });
    expect(svc.getSequencerMods(id, "Synth 1", 1).chainRule).toEqual({ times: 2, then: 3, orElse: null });
    expect(svc.getChainSettings(id)).toMatchObject({ chainMode: true, blocked: null });
    expect(svc.getChainSettings(id).scenes[1]).toEqual({ scene: 2, chainMode: false, repeats: 3 });
    expect(svc.arrangement(id, { source: "current" }).tracks[0]!.plays.map((p) => p.pattern + 1)).toEqual([1, 1, 3]);
    while (svc.undo(id));
    expect(svc.bytes(id)).toEqual(start);
  });
});
