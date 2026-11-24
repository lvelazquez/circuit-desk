import { describe, expect, it } from "vitest";
import * as P from "@circuit-desk/patch";
import * as L from "./layout.ts";
import { blankProject } from "./testing.ts";
import { readProjectOwnSynth, writeProjectOwnSynthBlocks } from "./ownsynth.ts";
import { OWN_SYNTH_FIELDS, tilingProblem } from "./registry.ts";

function granularPad(): Uint8Array {
  const pad = P.initOwnPatchBytes();
  pad[4] = 0b1011;
  pad[22] = 12;                                              // code 17: pitch +12
  P.sealOwnPatch(pad);
  pad.set([0xb6, 0x50 + 7, 0, 30], P.OWN_BLOCKS.voice.at);
  pad.set([0xc4, 0, 0, 0, 0, 0, 0], P.OWN_BLOCKS.oscMod.at); P.sealOwnBlock(pad, "oscMod");
  return pad;
}

describe("own synth saved in a project", () => {
  it("has a record registry that tiles 172 bytes", () => {
    expect(tilingProblem(OWN_SYNTH_FIELDS, P.OWN_PAD_LEN)).toBeNull();
  });

  it("finds nothing in a stock project", () => {
    const p = { bytes: blankProject() };
    expect(readProjectOwnSynth(p, 0)).toBeNull();
    expect(readProjectOwnSynth(p, 1)).toBeNull();
  });

  it("reads MIDI 2's record back from its blocks, with the 0xCB extension and the FM-8 record", () => {
    const bytes = blankProject();
    const pad = granularPad();
    const fm8 = P.fm8RecordBytes(Array.from({ length: P.FM8_PARAMS }, (_, i) => i % 64));
    writeProjectOwnSynthBlocks(bytes, 1, pad, fm8);
    const before = bytes.slice();
    const got = readProjectOwnSynth({ bytes }, 1)!;
    expect(Array.from(bytes)).toEqual(Array.from(before));   // reading changes nothing
    expect(got).toMatchObject({ track: 1, sumOk: true, extension: "0xCB" });
    expect(got.patch.engine).toBe("granular");
    expect(got.patch.codes[16]).toBe(12);
    expect(got.patch.voice).toMatchObject({ state: "ok", mode: 7, detune: 30 });
    expect(got.patch.oscMod.state).toBe("ok");
    expect(got.fm8?.state).toBe("ok");
    // the record's bytes come back, apart from 124..125 (the project's sum lives there) and 171
    for (let i = 0; i < 171; i++) if (i !== 124 && i !== 125) expect(got.pad[i], `byte ${i}`).toBe(pad[i]);
    expect(readProjectOwnSynth({ bytes }, 0)).toBeNull();
  });

  it("refuses blocks with the wrong tag or index, and flags a wrong sum", () => {
    const bytes = blankProject();
    writeProjectOwnSynthBlocks(bytes, 0, granularPad());
    const o = L.notePatternOffset(2, 3) + L.SETT + 8;
    const wrongIndex = bytes.slice(); wrongIndex[o + 1] = 0x04 + 1;
    expect(readProjectOwnSynth({ bytes: wrongIndex }, 0)).toBeNull();
    const wrongSum = bytes.slice(), at = L.notePatternOffset(2, 0) + L.SETT + 8 + 2 + 10;
    wrongSum[at] = (wrongSum[at] ?? 0) ^ 1;
    expect(readProjectOwnSynth({ bytes: wrongSum }, 0)?.sumOk).toBe(false);
  });
});
