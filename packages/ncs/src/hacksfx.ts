// What the CIRCUIT-HACKS firmware's audio features (outside its own synth) store in a project file.
// Read-only: nothing here writes project bytes. A stock firmware ignores all of it.
//
// The layouts are those of the release candidates (circuit-hacks-rc, MIT, (c) 2026 Ghillermo; paths
// below are in that repository). A project tail can hold garbage, so every block needs its mark and,
// where the firmware has one, its checksum.
//
// - "XMEM": 65 reserved bytes spread over the project, drum and patch stores (tools/persist19.py:43-46,
//   FLAT). Drums: 9 bytes each from flat index 28; signature 21 in bits 3-7 of drum 1's last byte,
//   without which the firmware zeroes them (persist19.py:51-53, c_xm_validate). Byte c-1 holds the
//   value of code c (tools/drums2_dsp.py:31) in bits 0-6 and bit c-1 of the "extended values" in bit 7
//   (persist19.py:8-11); byte 8 bits 0-2 the filter mode, stored 0 and 4 swapped for the DSP
//   (persist19.py:155-162, FSEL_STOCK0).
// - Distortion type: two bits per drum scattered over those mode bytes (persist19.py:97-98, XT_BITS).
// - Attack, start, cut: "DRX1" at tail + 160, a sum, 3 bytes per drum (persist19.py:107-108, c_k3sum);
//   without it the old start nibble counts as 8 × (persist19.py c_k3init, STARTFIX).
// - Side-chain triggered by a note track's pattern: 0xC5, two nibble bytes, a check byte at tail + 596
//   (tools/scpat.py:39, c_spok / c_spget).
// - Master FX knobs and compressor attack / release: "MFX1" at tail + 128 (tools/fxsess.py:298-299,
//   c_fssumv). What is held or latched is not saved, and the compressor is switched on in the
//   device's own settings.
// - Master FX bottom row (pads 26–32): XMEM bytes 0–27, 7 slots × 4: bits 0-6 a knob each, bit 7 of
//   bytes 0-2 the effect (top pad 0-5) and of byte 3 "assigned" (tools/build_sc17.py:1672-1690
//   c_stype / c_sassign). A load unassigns an effect above 5 (tools/persist19.py:632-642), so slots
//   of the sample or the gesture do not come back. Pad 31's bytes hold the mechanical gesture's knobs.
import * as L from "./layout.ts";
import type { Project } from "./project.ts";

/** The bytes of a synth patch the mod keeps its drum settings in (reserved on the stock firmware). */
export const HACKS_PATCH_KEPT: readonly number[] = [18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 101, 103, 104, 111, 112, 113, 114, 115];

/** Where each of the 65 XMEM bytes is in the file (persist19.py:43-46; the stores' file offsets are :67). */
const XMEM: readonly number[] = [
  ...[11, 12, 13, 14, 15, 30].map((o) => L.PROJECT_PARAMS + o),
  ...[7, 8, 9, 10, 18, 19, 20, 21, 29, 30, 31, 32, 40, 41, 42].map((o) => L.DRUM_BLOCK + o),
  ...[0, 1].flatMap((s) => HACKS_PATCH_KEPT.map((o) => L.PATCH0 + s * L.PATCH_SIZE + o)),
];
const XM_DRUMS = 28;
const XM_PER_DRUM = 9;
const XM_SIGNATURE = 21;
/** (flat index, mask) of the distortion type's two bits, per drum. */
const DIST_BITS: readonly (readonly [readonly [number, number], readonly [number, number]])[] = [
  [[45, 0x40], [45, 0x80]],
  [[45, 0x08], [45, 0x10]],
  [[54, 0x08], [54, 0x10]],
  [[63, 0x08], [63, 0x10]],
];

const TAIL_MFX = 128;
const TAIL_DRX = 160;
const TAIL_SIDECHAIN = 596;
/** Start and cut stop at 120 / 128 of the sample (persist19.py:109). */
const TRIM_MAX = 120;

export type DrumFilterMode = "tilt" | "bandpass" | "notch" | "comb" | "dj";
export type DrumDistortionType = "stock" | "soft" | "hard" | "fold";
/** By the stored value 0–4 (persist19.py:155-162). */
const FILTER_MODES: readonly DrumFilterMode[] = ["tilt", "bandpass", "notch", "comb", "dj"];
const DISTORTION_TYPES: readonly DrumDistortionType[] = ["stock", "soft", "hard", "fold"];

/** One drum's values of the knobs the mod adds. All zero, "tilt" and "stock" = the sample as on a stock unit. */
export interface DrumFx {
  /** -64..63: envelope → pitch. */
  pitchEnv: number;
  /** 0..127: ring modulator frequency. */
  ringFreq: number;
  /** -64..63: above 0 tremolo, below 0 each hit starts further into the sample. */
  lfo: number;
  /** -64..63: from 0 up a free rate, below 0 a tempo division. */
  lfoSpeed: number;
  /** -64..63: envelope → filter frequency. */
  envCutoff: number;
  /** 0..127. */
  resonance: number;
  /** -64..63: left a slower attack, right a longer decay, of the pitch and filter envelope. */
  envShape: number;
  /** 0..127: ring modulator amount. */
  ringAmount: number;
  filter: DrumFilterMode;
  /** 0 = off, 1..15. */
  bitcrush: number;
  distortionType: DrumDistortionType;
  /** 0..127: amplitude attack, up to 1 s. */
  attack: number;
  /** 0..120: start point, in 128ths of the sample. */
  start: number;
  /** 0..120: cut from the end, in 128ths of the sample. */
  cut: number;
}

export const NEUTRAL_DRUM_FX: DrumFx = {
  pitchEnv: 0, ringFreq: 0, lfo: 0, lfoSpeed: 0, envCutoff: 0, resonance: 0, envShape: 0, ringAmount: 0,
  filter: "tilt", bitcrush: 0, distortionType: "stock", attack: 0, start: 0, cut: 0,
};

/** The audio settings of the mod that the preview plays. */
export interface HacksSound {
  /** Drum 1–4; null = nothing of the mod's stored for it. */
  drums: (DrumFx | null)[];
  /** Synth 1, Synth 2, MIDI 1, MIDI 2: the note track (0–3) whose pattern notes duck it instead of a drum, or null. */
  sidechainSources: (number | null)[];
}

const u8 = (p: Project, i: number): number => p.bytes[i] ?? 0;
const xm = (p: Project, i: number): number => u8(p, XMEM[i]!);
function hasMark(p: Project, at: number, mark: string): boolean {
  for (let i = 0; i < mark.length; i++) if (u8(p, at + i) !== mark.charCodeAt(i)) return false;
  return true;
}
function sumOf(p: Project, from: number, to: number): number {
  let s = 0;
  for (let i = from; i < to; i++) s += u8(p, i);
  return s & 0xff;
}
const signed7 = (v: number): number => ((v & 0x7f) ^ 0x40) - 0x40;

function xmemSigned(p: Project): boolean {
  return xm(p, XM_DRUMS + 8) >> 3 === XM_SIGNATURE;
}

/** Attack, start and cut of a drum from the "DRX1" block, or null without a whole one. */
function trimBlock(p: Project, drum: number): { attack: number; start: number; cut: number } | null {
  const at = L.TAIL + TAIL_DRX;
  if (!hasMark(p, at, "DRX1") || ((sumOf(p, at + 5, at + 17) ^ 0x5a) & 0xff) !== u8(p, at + 4)) return null;
  const v = (k: number): number => u8(p, at + 5 + 3 * drum + k);
  return { attack: Math.min(127, v(0)), start: Math.min(TRIM_MAX, v(1)), cut: Math.min(TRIM_MAX, v(2)) };
}

/** The mod's values for drum 0–3, or null when the project stores none (or only neutral ones). */
export function readDrumFx(p: Project, drum: number): DrumFx | null {
  const fx: DrumFx = { ...NEUTRAL_DRUM_FX };
  let startNibble = 0;
  if (xmemSigned(p)) {
    const at = XM_DRUMS + XM_PER_DRUM * drum;
    const byte = (code: number): number => xm(p, at + code - 1);
    let ext = 0;
    for (let c = 1; c <= 8; c++) ext |= (byte(c) >> 7) << (c - 1);
    fx.pitchEnv = signed7(byte(1));
    fx.ringFreq = byte(2) & 0x7f;
    fx.lfo = signed7(byte(3));
    fx.lfoSpeed = signed7(byte(4));
    fx.envCutoff = signed7(byte(5));
    fx.resonance = byte(6) & 0x7f;
    fx.envShape = signed7(byte(7));
    fx.ringAmount = byte(8) & 0x7f;
    fx.filter = FILTER_MODES[byte(9) & 7] ?? "tilt";
    fx.bitcrush = ext >> 4;
    startNibble = ext & 15;
    const type = DIST_BITS[drum]!.reduce((t, [i, mask], bit) => (xm(p, i) & mask ? t | (1 << bit) : t), 0);
    fx.distortionType = DISTORTION_TYPES[type]!;
  }
  const trim = trimBlock(p, drum);
  if (trim) Object.assign(fx, trim);
  else fx.start = Math.min(TRIM_MAX, 8 * startNibble);
  const neutral = (Object.keys(NEUTRAL_DRUM_FX) as (keyof DrumFx)[]).every((k) => fx[k] === NEUTRAL_DRUM_FX[k]);
  return neutral ? null : fx;
}

/** For Synth 1, Synth 2, MIDI 1, MIDI 2: the note track whose notes trigger its side-chain, or null (the stock's drum). */
export function readSidechainSources(p: Project): (number | null)[] {
  const at = L.TAIL + TAIL_SIDECHAIN;
  const a = u8(p, at + 1), b = u8(p, at + 2);
  const valid = u8(p, at) === 0xc5 && ((a ^ b ^ 0x5a) & 0xff) === u8(p, at + 3);
  return [0, 1, 2, 3].map((t) => {
    if (!valid) return null;
    const own = ((t < 2 ? a : b) >> ((t & 1) * 4)) & 15;
    return own >= 1 && own <= 4 ? own - 1 : null;
  });
}

/** What the preview plays of the mod's audio settings, or null when the project has none. */
export function readHacksSound(p: Project): HacksSound | null {
  const drums = [0, 1, 2, 3].map((d) => readDrumFx(p, d));
  const sidechainSources = readSidechainSources(p);
  return drums.some((d) => d !== null) || sidechainSources.some((s) => s !== null) ? { drums, sidechainSources } : null;
}

export interface HacksMasterFx {
  /** Five effects × K1–K4. */
  knobs: number[];
  compressorAttack: number;
  compressorRelease: number;
}

export interface HacksFxSlot {
  /** Top pad 0–5: Gater, Auto-Filter low, high pass, Digitise, Phaser, Glitch. */
  effect: number;
  knobs: number[];
}

export interface HacksFxSlots {
  /** Pads 26–30; null = nothing assigned. */
  slots: (HacksFxSlot | null)[];
  /** Pad 31's K1–K4: moves, kind, stop time, start time. */
  gestureKnobs: number[];
}

/** The bottom-row assignments the project stores, or null without the mod's signature. */
export function readHacksFxSlots(p: Project): HacksFxSlots | null {
  if (!xmemSigned(p)) return null;
  const four = (j: number): number[] => [0, 1, 2, 3].map((k) => xm(p, 4 * j + k));
  const slots = [0, 1, 2, 3, 4].map((j) => {
    const b = four(j);
    const effect = (b[0]! >> 7) | ((b[1]! >> 7) << 1) | ((b[2]! >> 7) << 2);
    return b[3]! >> 7 && effect <= 5 ? { effect, knobs: b.map((v) => v & 0x7f) } : null;
  });
  return { slots, gestureKnobs: four(5).map((v) => v & 0x7f) };
}

/** The Master FX block saved with the project, or null. */
export function readHacksMasterFx(p: Project): HacksMasterFx | null {
  const at = L.TAIL + TAIL_MFX;
  if (!hasMark(p, at, "MFX1") || ((sumOf(p, at + 5, at + 27) ^ 0xa6) & 0xff) !== u8(p, at + 4)) return null;
  const v = (i: number): number => u8(p, at + i) & 0x7f;
  return { knobs: Array.from({ length: 20 }, (_, i) => v(5 + i)), compressorAttack: v(25), compressorRelease: v(26) };
}

/**
 * A whole patch about to replace Synth 1 (0) or Synth 2 (1)'s: when the project stores the mod's
 * settings, those bytes stay the project's, as the device keeps them on a patch change
 * (persist19.py BLOB_KEEP). Otherwise the patch is returned as it is.
 */
export function keepHacksPatchBytes(p: Project, synth: number, patch: Uint8Array): Uint8Array {
  if (!xmemSigned(p)) return patch;
  const out = patch.slice();
  for (const o of HACKS_PATCH_KEPT) out[o] = u8(p, L.PATCH0 + synth * L.PATCH_SIZE + o);
  return out;
}
