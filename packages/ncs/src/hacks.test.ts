import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import * as L from "./layout.ts";
import { hacksFeatures, noteStepMod, playOrderSteps, readArpeggiator, readDrumStepMods, readHacksChains, readMutateSettings, readPlayOrder } from "./hacks.ts";
import { openProject, toBytes } from "./project.ts";
import { blankProject, noisyProject, setArp, setChains, withScn3 } from "./testing.ts";

const open = (b: Uint8Array): ReturnType<typeof openProject> => openProject(b);

describe("CIRCUIT-HACKS step bytes", () => {
  it("splits a note step's bytes 2 and 3", () => {
    expect(noteStepMod(0, 0)).toEqual({ mutate: 0, frequency: 1, dynamics: 0, microMoves: false });
    expect(noteStepMod(5, 3 | (2 << 4) | 0x40)).toEqual({ mutate: 5, frequency: 4, dynamics: 2, microMoves: true });
  });

  it("reads drum step bytes only in a project marked DQ", () => {
    const b = blankProject();
    b[L.drumPatternOffset(1, 2) + 0x88 + 3] = 2 | (1 << 3) | 4 | (1 << 6);
    expect(readDrumStepMods(open(b), 1, 2)).toBeNull();
    b[L.TAIL + 998] = 0x44; b[L.TAIL + 999] = 0x51;
    expect(readDrumStepMods(open(b), 1, 2)![3]).toEqual({ mutate: 5, frequency: 2, dynamics: 2, microMoves: false });
  });

  it("reads the mutate factor only from a byte with its tag", () => {
    const b = blankProject();
    b[L.TAIL + 536] = 0xa3; b[L.TAIL + 537] = 0xac; b[L.TAIL + 540] = 0xb8;
    const p = open(b);
    expect(readMutateSettings(p, 0)).toEqual({ factor: 2, drumMicroMoves: false });
    expect(readMutateSettings(p, 1)).toEqual({ factor: 1, drumMicroMoves: false });
    expect(readMutateSettings(p, 4)).toEqual({ factor: 8, drumMicroMoves: true });
  });
});

describe("play orders", () => {
  it("reads settings byte 7, refusing impossible values", () => {
    const b = blankProject();
    b[L.notePatternOffset(0, 0) + L.SETT + 7] = 1;
    b[L.drumPatternOffset(0, 1) + L.DSETT + 7] = 2;
    b[L.notePatternOffset(0, 2) + L.SETT + 7] = 3;
    const p = open(b);
    expect(readPlayOrder(p, 0, 0)).toBe("fractal");
    expect(readPlayOrder(p, 4, 1)).toBe("deconstructed");
    expect(readPlayOrder(p, 0, 2)).toBeNull();
  });

  it("grows the fractal run and walks the diagonals", () => {
    expect(playOrderSteps("fractal", 2, 4)).toEqual([2, 2, 3, 2, 3, 4]);
    expect(playOrderSteps("deconstructed", 0, 15)).toEqual([0, 5, 10, 15, 1, 6, 11, 12, 2, 7, 8, 13, 3, 4, 9, 14]);
    expect(playOrderSteps("deconstructed", 1, 17)).toEqual([5, 10, 15, 1, 6, 11, 12, 2, 7, 8, 13, 3, 4, 9, 14, 16, 17]);
  });
});

describe("tail blocks and chains", () => {
  it("reads an arpeggiator only when the block's checksum is right", () => {
    const b = blankProject();
    setArp(b, 1, 2, 0x80 | 4 | (4 << 3), 1 | (2 << 2) | (3 << 4) | (1 << 6));
    expect(readArpeggiator(open(b), 1, 2)).toEqual({ order: "fractal", rate: 3, spread: 1, octaveEvery: 2, groove: 3, reset: 1 });
    expect(readArpeggiator(open(b), 1, 3)).toBeNull();
    b[L.TAIL + 284]! ^= 1;
    expect(readArpeggiator(open(b), 1, 2)).toBeNull();
  });

  it("reads group chains, scene flags and repeats", () => {
    const b = blankProject();
    setChains(b, { live: 1, sceneModes: [1], repeats: [3, 200] });
    // Track 1: patterns 1-2 once, then pattern 5 four times; scene 1 saves it for track 2.
    const word = (0 | (1 << 3)) | ((4 | (3 << 6)) << 10) | 0x40000000;
    const c = readHacksChains(open(withScn3(b, { current: { 0: word }, scenes: { 0: { 1: word } } })))!;
    expect(c.chainMode).toBe(true);
    expect(c.current[0]).toEqual([{ start: 0, end: 1, repeats: 1 }, { start: 4, end: 4, repeats: 4 }]);
    expect(c.current[1]).toBeNull();
    expect(c.scenes[0]).toMatchObject({ chainMode: true, repeats: 3 });
    expect(c.scenes[0]!.chains![1]).toHaveLength(2);
    expect(c.scenes[1]).toEqual({ chainMode: false, repeats: 1, chains: null });
  });

  it("ignores chains whose checksums do not match the project", () => {
    const b = blankProject();
    setChains(b, { live: 1 });
    const whole = withScn3(b, { current: { 0: 0 } });
    whole[L.SCENE0]! ^= 1;           // a scene changed after the section was written
    whole[L.TAIL + 24]! ^= 1;        // and the chain block's own sum
    expect(readHacksChains(open(whole))).toBeNull();
    expect(hacksFeatures(open(blankProject()))).toEqual([]);
  });

  it("never throws or writes on a file of noise", () => {
    const raw = noisyProject(3);
    const p = open(raw);
    hacksFeatures(p);
    expect(readHacksChains(p)).toBeNull();
    expect(toBytes(p)).toEqual(raw);
  });
});

const CARD = process.env["CIRCUIT_DESK_CARD"] ?? join(homedir(), "Circuit Desk", "Card copy", "2026-11-19");
const TRACKS = join(CARD, "Tracks");
function projects(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) projects(p, out);
    else if (/\.ncs$/i.test(name)) out.push(p);
  }
  return out;
}

describe.skipIf(!existsSync(TRACKS))(`CIRCUIT-HACKS decoding of the card copy at ${CARD}`, () => {
  it("finds none of the sequencer features (stock projects)", () => {
    const files = existsSync(TRACKS) ? projects(TRACKS) : [];
    expect(files.length).toBeGreaterThan(0);
    const found = files.flatMap((f) => {
      const x = hacksFeatures(open(new Uint8Array(readFileSync(f))));
      return x.length ? [`${relative(CARD, f)}: ${x.join(", ")}`] : [];
    });
    expect(found).toEqual([]);
  });
});
