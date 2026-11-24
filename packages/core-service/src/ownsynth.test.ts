import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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
});
