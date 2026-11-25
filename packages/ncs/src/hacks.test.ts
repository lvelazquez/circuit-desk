import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import * as L from "./layout.ts";
import { hacksFeatures, mutateListPatterns, noteStepMod, readChainRules, readExtraLanes, readJumpTargets, readPatternMutate, readStepDrummer, playOrderSteps, readArpeggiator, readDrumStepMods, readHacksChains, readMutateSettings, readPlayOrder } from "./hacks.ts";
import { openProject, toBytes } from "./project.ts";
import { blankProject, noisyProject, setArp, setChains, setStepDrummer, withScn3, withXln1 } from "./testing.ts";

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

describe("the own synth's extra lanes and step-drummer", () => {
  it("reads the XLN1 section only while it matches the MIDI patterns", () => {
    const b = blankProject();
    const file = withXln1(b, { 9: [{ code: 5, points: [[2, 1, 99]] }, { code: 77, points: [] }] });
    const lanes = readExtraLanes(open(file))!;
    expect(lanes[1]![1]!.map((l) => [l.code, l.values[5], l.values[4]])).toEqual([[5, 99, 255]]);
    expect(lanes[0]![0]).toEqual([]);
    expect(readExtraLanes(open(b))).toBeNull();
    file[L.MIDI0]! ^= 1;
    expect(readExtraLanes(open(file))).toBeNull();
  });

  it("takes the step-drummer from the patch and its PV block", () => {
    const b = blankProject();
    setStepDrummer(b, 1, { destination: 4, page2: 2, pitchVelocity: true });
    expect(readStepDrummer(open(b), 1)).toEqual({ destination: 4, page2: 2, pitchVelocity: true, fxSequencer: false });
    expect(readStepDrummer(open(b), 0)).toBeNull();
    b[L.TAIL + 994]! ^= 1;                 // a bad check: the block is not read, the patch's row stays
    expect(readStepDrummer(open(b), 1)).toEqual({ destination: 4, page2: null, pitchVelocity: false, fxSequencer: false });
  });
});

describe("pattern mutate, RC chain rules and the jump sequencer", () => {
  it("makes the same lists as the builder's model (tools/patmut.py model)", () => {
    const list = (t: number, first: number, last: number, seed: number, s0: number, s1: number): number[] =>
      mutateListPatterns(t, first, last, { tracks: 255, seed, s0, s1 });
    expect(list(0, 0, 3, 0x1234, 0, 0)).toEqual([2, 1, 1, 3]);
    expect(list(1, 0, 7, 0xbeef, 108, 3)).toEqual([0, 1, 0, 3, 6, 7, 6, 3]);
    expect(list(2, 2, 4, 7, 22, 2)).toEqual([3]);
    expect(list(7, 1, 6, 40000, 239, 1)).toEqual([1, 2, 3, 6, 5]);
    expect(list(4, 0, 1, 65535, 12, 2)).toEqual([1, 0, 1, 0, 1, 0, 1, 0]);
  });

  it("reads the live and scene lists only with their mark and checks", () => {
    const b = blankProject(), t = L.TAIL + 367;
    b.set([0xb7, 1, 0, 0x34, 0x12, 5, 1], t);
    b[t + 7] = (1 + 0x34 + 0x12 + 5 + 1) ^ 0x5a;
    const at = L.SCENE0 + 2 * L.SCENE_SIZE;
    b.set([2, 9, 0, 3, 0], at + 34);
    b[at + 39] = (2 + 9 + 3) ^ 0xa5;
    expect(readPatternMutate(open(b))!.scenes[2]).toBeNull();    // the scene is not saved
    b[at + L.SCENE_SAVED] = 1;
    const m = readPatternMutate(open(b))!;
    expect(m.current).toEqual({ tracks: 1, seed: 0x1234, s0: 5, s1: 1 });
    expect(m.scenes[2]).toEqual({ tracks: 2, seed: 9, s0: 3, s1: 0 });
    b[t + 7]! ^= 1;
    expect(readPatternMutate(open(b))!.current).toBeNull();
  });

  it("reads per-pattern rules only where no later build can have written", () => {
    const b = blankProject();
    setChains(b, { live: 1 });
    b.set([3, 2, 0], L.notePatternOffset(0, 0) + L.SETT + 4);
    b.set([1, 1, 1], L.drumPatternOffset(0, 1) + L.DSETT + 4);
    const rules = readChainRules(open(b))!;
    expect(rules[0]![0]).toEqual({ times: 3, b: 1, c: null });
    expect(rules[4]![1]).toEqual({ times: 1, b: 0, c: 0 });
    expect(readChainRules(open(withScn3(b, {})))).toBeNull();
    expect(readChainRules(open(withXln1(b, {})))).toBeNull();
    b[L.TAIL] = 0;
    expect(readChainRules(open(b))).toBeNull();
  });

  it("reads jump targets behind their signature", () => {
    const b = blankProject();
    b.set([5, 4, 0xa7], L.TAIL + 364);
    expect(readJumpTargets(open(b))).toEqual([4, null]);   // MIDI 2 pointing at itself is none
    b[L.TAIL + 366] = 0x55;
    expect(readJumpTargets(open(b))).toEqual([null, null]);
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
