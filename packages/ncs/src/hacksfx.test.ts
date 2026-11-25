// Synthetic bytes only; the card copy is read, never written.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import * as L from "./layout.ts";
import { openProject } from "./project.ts";
import { HACKS_PATCH_KEPT, NEUTRAL_DRUM_FX, keepHacksPatchBytes, readHacksFxSlots, readHacksMasterFx, readHacksSound, readSidechainSources } from "./hacksfx.ts";
import { blankProject, noisyProject } from "./testing.ts";

// persist19.py's flat bytes, written out by hand: drum d's nine bytes are at flat 28 + 9d (+0..+8).
const DRUMS_AT = [
  // flat 28..36: Synth 1 patch offsets 25..31, 101, 103
  [25, 26, 27, 28, 29, 30, 31, 101, 103].map((o) => L.PATCH0 + o),
  // flat 37..45: Synth 1 patch 104, 111..115, then Synth 2 patch 18..20
  [...[104, 111, 112, 113, 114, 115].map((o) => L.PATCH0 + o), ...[18, 19, 20].map((o) => L.PATCH0 + L.PATCH_SIZE + o)],
];

const { PATCH0, PATCH_SIZE } = L;

const put = (b: Uint8Array, at: number, text: string): void => { for (let i = 0; i < text.length; i++) b[at + i] = text.charCodeAt(i); };
const sum = (b: Uint8Array, from: number, to: number): number => b.subarray(from, to).reduce((s, v) => s + v, 0) & 0xff;

function setDrx(b: Uint8Array, drum: number, attack: number, start: number, cut: number): void {
  const at = L.TAIL + 160;
  put(b, at, "DRX1");
  b.set([attack, start, cut], at + 5 + 3 * drum);
  b[at + 4] = sum(b, at + 5, at + 17) ^ 0x5a;
}

/** Drum 1 with every knob set, drum 2 with only the old start nibble. */
function modProject(): Uint8Array {
  const b = blankProject("Mod");
  const [d0, d1] = DRUMS_AT as [number[], number[]];
  // Codes 1..8: pitch env -10, ring freq 90, LFO -5, speed -3, env→cutoff 20, resonance 100, shape 12, ring amount 7.
  const values = [-10 & 0x7f, 90, -5 & 0x7f, -3 & 0x7f, 20, 100, 12, 7];
  const ext = (9 << 4) | 3; // bitcrush 9, old start 3
  values.forEach((v, i) => { b[d0[i]!] = v | (((ext >> i) & 1) << 7); });
  b[d0[8]!] = (21 << 3) | 2; // signature, notch
  // Distortion type of drum 1 = fold (3): bits 0x40 and 0x80 of drum 2's mode byte; drum 2 = soft (bit 0x08 of its own).
  b[d1[8]!] = 0x40 | 0x80 | 0x08 | 4; // …and drum 2's filter: DJ
  b[d1[0]!] = 0x80; // ext bit 0 of drum 2: old start nibble 1
  return b;
}

describe("CIRCUIT-HACKS audio settings", () => {
  it("finds nothing in a blank project", () => {
    const p = openProject(blankProject());
    expect(readHacksSound(p)).toBeNull();
    expect(readHacksMasterFx(p)).toBeNull();
  });

  it("reads the drum knobs from the reserved bytes", () => {
    const s = readHacksSound(openProject(modProject()))!;
    expect(s.drums[0]).toEqual({
      pitchEnv: -10, ringFreq: 90, lfo: -5, lfoSpeed: -3, envCutoff: 20, resonance: 100, envShape: 12, ringAmount: 7,
      filter: "notch", bitcrush: 9, distortionType: "fold", attack: 0, start: 24, cut: 0,
    });
    expect(s.drums[1]).toEqual({ ...NEUTRAL_DRUM_FX, filter: "dj", distortionType: "soft", start: 8 });
    expect(s.drums.slice(2)).toEqual([null, null]);
  });

  it("ignores them without the signature", () => {
    const b = modProject();
    b[DRUMS_AT[0]![8]!] = (20 << 3) | 2;
    expect(readHacksSound(openProject(b))).toBeNull();
  });

  it("takes attack, start and cut from a whole DRX1 block, over the old start", () => {
    const b = modProject();
    setDrx(b, 0, 64, 127, 10);
    expect(readHacksSound(openProject(b))!.drums[0]).toMatchObject({ attack: 64, start: 120, cut: 10 });
    expect(readHacksSound(openProject(b))!.drums[1]).toMatchObject({ start: 0 });
    b[L.TAIL + 164] = b[L.TAIL + 164]! ^ 1;
    expect(readHacksSound(openProject(b))!.drums[0]).toMatchObject({ attack: 0, start: 24, cut: 0 });
  });

  it("reads note-track side-chain sources only with a matching check byte", () => {
    const b = blankProject(), at = L.TAIL + 596;
    b.set([0xc5, 0x31, 0x04, 0x31 ^ 0x04 ^ 0x5a], at); // Synth 1 ← Synth 1, Synth 2 ← MIDI 1, MIDI 1 ← MIDI 2, MIDI 2 ← drum
    expect(readSidechainSources(openProject(b))).toEqual([0, 2, 3, null]);
    b[at + 3] = 0;
    expect(readSidechainSources(openProject(b))).toEqual([null, null, null, null]);
  });

  it("reads the Master FX block only with its checksum", () => {
    const b = blankProject(), at = L.TAIL + 128;
    put(b, at, "MFX1");
    b[at + 5] = 99; b[at + 25] = 11; b[at + 26] = 22;
    b[at + 4] = sum(b, at + 5, at + 27) ^ 0xa6;
    const m = readHacksMasterFx(openProject(b))!;
    expect([m.knobs.length, m.knobs[0], m.compressorAttack, m.compressorRelease]).toEqual([20, 99, 11, 22]);
    b[at + 4] = b[at + 4]! ^ 1;
    expect(readHacksMasterFx(openProject(b))).toBeNull();
  });

  it("takes nothing from a project full of garbage", () => {
    for (let seed = 1; seed <= 20; seed++) {
      const p = openProject(noisyProject(seed));
      expect(readSidechainSources(p)).toEqual([null, null, null, null]);
      expect(readHacksMasterFx(p)).toBeNull();
    }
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

describe.skipIf(!existsSync(TRACKS))(`card copy at ${CARD}`, () => {
  it("has none of CIRCUIT-HACKS' audio settings", () => {
    const found = projects(TRACKS).filter((f) => {
      const p = openProject(new Uint8Array(readFileSync(f)));
      return readHacksSound(p) !== null || readHacksMasterFx(p) !== null;
    });
    expect(found.map((f) => relative(CARD, f))).toEqual([]);
  });
});

describe("loading a whole patch over the mod's settings", () => {
  const patch = new Uint8Array(PATCH_SIZE).fill(7);
  const at = (s: number, o: number): number => PATCH0 + s * PATCH_SIZE + o;

  it("leaves a project without the mod's signature to the patch alone", () => {
    expect(keepHacksPatchBytes({ bytes: blankProject("x") }, 0, patch)).toBe(patch);
  });

  it("keeps the project's 22 bytes of that synth, and only those, when the signature is there", () => {
    const bytes = blankProject("x");
    // XMEM byte 36 (drum 1's ninth) is Synth 1's patch byte 103: bits 3-7 = 21 are the signature.
    bytes[at(0, 103)] = 21 << 3;
    for (const o of HACKS_PATCH_KEPT) bytes[at(1, o)] = 100;
    const out = keepHacksPatchBytes({ bytes }, 1, patch);
    for (let o = 0; o < PATCH_SIZE; o++) expect(out[o], `byte ${o}`).toBe(HACKS_PATCH_KEPT.includes(o) ? 100 : 7);
    expect(patch.every((v) => v === 7)).toBe(true);
  });
});

describe("Master FX bottom row", () => {
  // XMEM bytes 0..23, by hand: project params 11-15 and 30, then drum block offsets 7-10, 18-21, 29-32, 40-42, then Synth 1 patch 18-20.
  const AT = [...[11, 12, 13, 14, 15, 30].map((o) => L.PROJECT_PARAMS + o), ...[7, 8, 9, 10, 18, 19, 20, 21, 29, 30, 31, 32, 40, 41, 42].map((o) => L.DRUM_BLOCK + o), ...[18, 19, 20].map((o) => L.PATCH0 + o)];
  const slot = (b: Uint8Array, j: number, effect: number, knobs: number[], assigned = true): void => {
    knobs.forEach((v, k) => { b[AT[4 * j + k]!] = v | ((k < 3 ? (effect >> k) & 1 : assigned ? 1 : 0) << 7); });
  };

  it("reads each slot's effect and knobs and the gesture's knobs, only with the signature", () => {
    const b = blankProject();
    slot(b, 0, 4, [1, 2, 3, 4]);
    slot(b, 1, 5, [127, 40, 2, 70]);
    slot(b, 2, 0, [9, 9, 9, 9], false);
    // A load unassigns an effect above 5 (the sample, the gesture).
    slot(b, 3, 7, [5, 5, 5, 5]);
    slot(b, 5, 0, [40, 0, 60, 30], false);
    expect(readHacksFxSlots(openProject(b))).toBeNull();
    b[DRUMS_AT[0]![8]!] = 21 << 3;
    expect(readHacksFxSlots(openProject(b))).toEqual({
      slots: [{ effect: 4, knobs: [1, 2, 3, 4] }, { effect: 5, knobs: [127, 40, 2, 70] }, null, null, null],
      gestureKnobs: [40, 0, 60, 30],
    });
  });
});
