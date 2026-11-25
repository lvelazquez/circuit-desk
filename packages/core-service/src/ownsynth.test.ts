import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as N from "@circuit-desk/ncs";
import { OWN_BLOCKS, initOwnPatchBytes, sealOwnBlock, sealOwnPatch } from "@circuit-desk/patch";
import { blankProject } from "../../ncs/src/testing.ts";
import { ProjectService } from "./service.ts";

describe("CIRCUIT-HACKS own synth in a project", () => {
  it("is read for MIDI 2 only, as pages, and reported in the summary", () => {
    const root = mkdtempSync(join(tmpdir(), "cd-ownsynth-"));
    mkdirSync(join(root, "Sessions"));
    const b = blankProject("Own");
    const pad = initOwnPatchBytes();
    pad[4] = 0b0111;                                         // VA-drum
    sealOwnPatch(pad);
    pad.set([0xb6, 0x50 + 0, 5, 0], OWN_BLOCKS.voice.at);
    pad.set([0xc4, 0, 0, 0, 0, 0, 0], OWN_BLOCKS.oscMod.at); sealOwnBlock(pad, "oscMod");
    N.writeProjectOwnSynthBlocks(b, 1, pad);
    const file = join(root, "Sessions", "01_Own.ncs");
    writeFileSync(file, b);
    const svc = new ProjectService({ library: root, copies: join(root, "Copies"), exports: join(root, "Exports"), socket: join(root, "s") });
    const { id } = svc.openProject(file);
    expect(svc.summary(id).circuitHacksData.ownSynth).toEqual([null, "VA-drum"]);
    expect(svc.getOwnSynth(id, 1)).toBeNull();
    const o = svc.getOwnSynth(id, 2)!;
    expect(o).toMatchObject({ engine: "va-drum", recordState: "ok", projectSumOk: true, extension: "0xCB", status: "partial" });
    expect(o.pages[0]!.rows.find((r) => r.label === "Voice mode")?.text).toMatch(/^Retrigger/);
    expect(o.pages[1]!.rows.find((r) => r.code === 8)?.label).toBe("Filter decay");
    expect(() => svc.getOwnSynth(id, 3 as 1)).toThrow(/1 or 2/);
  });

  it("writes and removes an example patch as undoable edits, saved only to a copy", () => {
    const root = mkdtempSync(join(tmpdir(), "cd-ownwrite-"));
    mkdirSync(join(root, "Sessions"));
    const b = blankProject("Own");
    const file = join(root, "Sessions", "01_Own.ncs");
    writeFileSync(file, b);
    const svc = new ProjectService({ library: root, copies: join(root, "Copies"), exports: join(root, "Exports"), socket: join(root, "s") });
    const { id } = svc.openProject(file);
    expect(svc.ownSynthExamples()[0]).toEqual({ id: "ch01", name: "Ladder Bass", engine: expect.any(String) });

    const changed = svc.writeOwnSynth(id, 2, "ch01");
    expect(changed.every((r) => r.field === "MIDI 2 own synth" && r.status === "partial")).toBe(true);
    expect(svc.getOwnSynth(id, 2)).toMatchObject({ name: "Ladder Bass", recordState: "ok", projectSumOk: true });
    expect(svc.getOwnSynth(id, 1)).toBeNull();
    const written = svc.bytes(id);
    expect(svc.undo(id)).toBe(true);
    expect(svc.bytes(id)).toEqual(b);
    expect(svc.redo(id)).toBe(true);
    expect(svc.bytes(id)).toEqual(written);

    expect(svc.removeOwnSynth(id, 2).length).toBeGreaterThan(0);
    expect(svc.getOwnSynth(id, 2)).toBeNull();
    expect(svc.removeOwnSynth(id, 2)).toEqual([]);
    svc.undo(id);
    expect(svc.bytes(id)).toEqual(written);

    const saved = svc.save(id);
    expect(saved.path.startsWith(join(root, "Copies"))).toBe(true);
    expect(new Uint8Array(readFileSync(saved.path))).toEqual(written);
    expect(new Uint8Array(readFileSync(file))).toEqual(b);
    expect(() => svc.writeOwnSynth(id, 1, "nope")).toThrow(/no example patch/);
    expect(() => svc.writeOwnSynth(id, 3 as 1, "ch01")).toThrow(/1 or 2/);
  });
});
