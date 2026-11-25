import { describe, expect, it } from "vitest";
import * as P from "@circuit-desk/patch";
import { HACKS_PATCHES } from "@circuit-desk/patch/hacks";
import * as L from "./layout.ts";
import { blankProject, noisyProject, withModTrailer } from "./testing.ts";
import { removeOwnSynth, writeOwnSynth } from "./edit.ts";
import { readTrailer } from "./project.ts";
import { readProjectOwnSynth, writeProjectOwnSynthBlocks } from "./ownsynth.ts";
import { OWN_SYNTH_FIELDS, tilingProblem } from "./registry.ts";

function granularPad(): Uint8Array {
  const pad = P.initOwnPatchBytes();
  pad[4] = 0b1011;
  pad[22] = 12;                                              // code 17: pitch +12
  P.sealOwnPatch(pad);
  pad.set([0xb6, 0x50 + 7, 0, 30], P.OWN_BLOCKS.voice.at);
  pad.set([0xc4, 0, 0, 0, 0, 0, 0], P.OWN_BLOCKS.oscMod.at); P.sealOwnBlock(pad, "oscMod");
  const fm = new Uint8Array(P.OWN_BLOCKS.fm.len);             // "FM" version 3: the parameters are in the 8-operator record
  fm.set([0x46, 0x4d, 3, 0]);
  fm[20] = fm.reduce((s, v) => (s + v) & 0xff, 0x5a);
  pad.set(fm, P.OWN_BLOCKS.fm.at);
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

describe("writing an own synth into a project", () => {
  const touched = (a: Uint8Array, b: Uint8Array): number[] => Array.from(a).flatMap((v, i) => (v === b[i] ? [] : [i]));
  /** The bytes the device's save writes for MIDI `t`: 0xC6 and 0xC8 blocks of 32 bytes, 31 of the 0xCB one. */
  const owned = (t: 0 | 1, fm: boolean): Set<number> => {
    const spans = [
      ...Array.from({ length: 5 }, (_, k) => [L.notePatternOffset(2 + t, k), 32] as const),
      [L.notePatternOffset(3, 5 + t), 31] as const,
      ...(fm ? Array.from({ length: 8 }, (_, k) => [L.notePatternOffset(t, k), 32] as const) : []),
    ];
    return new Set(spans.flatMap(([o, n]) => Array.from({ length: n }, (_, i) => o + L.SETT + 8 + i)));
  };

  it("reads every example patch back, changing only its own blocks", () => {
    for (const patch of HACKS_PATCHES) for (const t of [0, 1] as const) {
      const before = noisyProject(3);
      const after = writeOwnSynth({ bytes: before }, t, patch.pad, patch.fm8).bytes;
      const got = readProjectOwnSynth({ bytes: after }, t)!;
      expect(got, patch.id).toMatchObject({ sumOk: true, extension: "0xCB" });
      expect(got.patch.state, patch.id).toBe("ok");
      expect(got.patch.engine, patch.id).toBe(patch.engine);
      // the record comes back apart from 124..125 (the project's sum) and 171 (not carried)
      expect(Array.from(got.pad).filter((_, i) => i !== 124 && i !== 125 && i !== 171), patch.id)
        .toEqual(Array.from(patch.pad).filter((_, i) => i !== 124 && i !== 125 && i !== 171));
      if (patch.fm8) expect(got.fm8Raw, patch.id).toEqual(patch.fm8);
      const own = owned(t, !!patch.fm8);
      expect(touched(before, after).filter((i) => !own.has(i)), patch.id).toEqual([]);
    }
  });

  it("removes only the tag bytes of that track's blocks", () => {
    const fm = HACKS_PATCHES.find((p) => p.fm8)!;
    let p = { bytes: noisyProject(5) };
    p = writeOwnSynth(writeOwnSynth(p, 0, fm.pad, fm.fm8), 1, fm.pad, fm.fm8);
    const removed = removeOwnSynth(p, 0);
    expect(readProjectOwnSynth(removed, 0)).toBeNull();
    expect(readProjectOwnSynth(removed, 1)).toEqual(readProjectOwnSynth(p, 1));
    const changed = touched(p.bytes, removed.bytes);
    expect(changed).toHaveLength(5 + 1 + 8);
    expect(changed.every((i) => removed.bytes[i] === 0 && owned(0, true).has(i))).toBe(true);
    // nothing of its own to remove: nothing changes, garbage included
    const stock = { bytes: noisyProject(9) };
    expect(removeOwnSynth(stock, 1).bytes).toEqual(stock.bytes);
  });

  it("refreshes the extra-lanes sum only when it matched, and refuses a bad record", () => {
    const patch = HACKS_PATCHES[0]!;
    const good = { bytes: withModTrailer(blankProject(), 2) };
    const written = writeOwnSynth(good, 0, patch.pad, patch.fm8);
    expect(readTrailer(written).extraLanes?.sumMatches).toBe(true);
    expect(readTrailer(written).extraLanes?.storedSum).not.toBe(readTrailer(good).extraLanes?.storedSum);
    expect(readTrailer(removeOwnSynth(written, 0)).extraLanes?.sumMatches).toBe(true);
    const stale = good.bytes.slice();
    stale[L.SESS_SIZE + L.XLN1_SUM_AT] = (stale[L.SESS_SIZE + L.XLN1_SUM_AT]! + 1) & 0xff;
    const out = writeOwnSynth({ bytes: stale }, 0, patch.pad, patch.fm8);
    expect(out.bytes.slice(L.SESS_SIZE)).toEqual(stale.slice(L.SESS_SIZE));
    expect(removeOwnSynth(out, 0).bytes.slice(L.SESS_SIZE)).toEqual(stale.slice(L.SESS_SIZE));
    const bad = patch.pad.slice(); bad[10] = bad[10]! ^ 1;
    expect(() => writeOwnSynth(good, 0, bad, null)).toThrow(/own-synth record/);
    expect(() => writeOwnSynth(good, 0, patch.pad.slice(0, 100), null)).toThrow(/own-synth record/);
  });
});
