// The data model of CIRCUIT-HACKS' 8-operator FM: parameter layout, tables, the 56 algorithms and the
// 4-operator -> 8-operator conversion.
//
// Ported from circuit-hacks-rc (MIT License, Copyright (c) 2026 Ghillermo): tools/fm8.py and
// tools/fmeng.py; the file:line of each part is given beside it. No Novation data.
import type { Fm8Record, OwnPatch } from "@circuit-desk/patch";

// ── Parameter layout (fm8.py:7-20, :28-36) ───────────────────────────────────────────────────

export const FM_OPS = 8;
export const FM_OPB = 24;
export const FM_PEG = 192;
export const FM_GLB = 200;
export const FM_PLEN = 216;
/** Offsets inside an operator's 24 bytes. */
export const O_R = 0, O_L = 4, O_BP = 8, O_LD = 9, O_RD = 10, O_LC = 11, O_RC = 12, O_RS = 13, O_AMS = 14, O_KVS = 15, O_OL = 16, O_MODE = 17,
  O_CRS = 18, O_FINE = 19, O_DET = 20;
/** Offsets inside the globals. */
export const G_ALG = 0, G_FB = 1, G_SYNC = 2, G_TRN = 3, G_NZ = 11, G_NZOP = 12;

// ── Units and tables (fm8.py:38-53) ──────────────────────────────────────────────────────────

/** Envelope units: 1/256 octave of amplitude; a DX7 level step is 32 of them. */
export const EMAX = 99 * 32;
export const STEP = 32;
export const FLOOR = 1800;
export const ATT_MUL = 4;
export const AMP0 = 126;
export const VEL_K = 49;
export const LS_K = 7;
export const RS_K = 5;
export const PEG_C = 50 * 32;
export const PEG_K = Math.floor((1024 * 4096) / (49 * 32));
export const KW_CAR = 0x3fffff;
export const M_FULL = 0x7fffff;
export const EXP: readonly number[] = Array.from({ length: 256 }, (_, f) => Math.round(65535 * 2 ** (-f / 256)));
export const SLOPE: readonly number[] = Array.from({ length: 128 }, (_, r) => Math.round(256 * 0.04 * 2 ** (r / 6.75)));
export const FIX: readonly number[] = Array.from({ length: 100 }, (_, f) => Math.round((10 ** (f / 100) * 2 ** 40) / 48000 / 8));
/** The brightness (SHAPE) as a factor x 256 (fmeng.py:631). */
export const BEXP: readonly number[] = Array.from({ length: 64 }, (_, i) => Math.round(256 * 2 ** ((i - 32) / 16)));
/** The highest operator frequency, in 2^24 per cycle a sample, and the AMP giving one radian (fmeng.py:555-556). */
export const NY = Math.round(0.45 * (1 << 24));
export const AACAP = Math.round((1 << 23) / (4 * Math.PI));
/** A voice whose envelopes are all below this (about -51 dB) is free (fm8arm.py:35). */
export const E_OFF = 868;

// ── The algorithms (fm8.py:59-147; the 4-operator routings from OLD_DEF) ─────────────────────

export interface FmAlgorithm {
  /** Operators computed: 4, 6 or 8. */
  n: number;
  /** [source, destination] pairs, operators numbered from 0. */
  mods: readonly (readonly [number, number])[];
  carriers: readonly number[];
  feedback: readonly [source: number, destination: number] | null;
  /** Bit k: operator k is heard or modulates. */
  used: number;
}

type Pairs = readonly (readonly [number, number])[];
type Routing = readonly [mods: Pairs, carriers: readonly number[], fb: readonly [number, number]];

interface OldAlg {
  mods: Pairs; car: readonly number[]; fb: number; pitch: boolean; nzop: number;
  sus: readonly number[]; det: readonly number[]; rof: readonly number[];
}
const old = (mods: Pairs, car: readonly number[], fb: number, pitch: boolean, nzop: number, sus: readonly number[], det: readonly number[], rof: readonly number[]): OldAlg =>
  ({ mods, car, fb, pitch, nzop, sus, det, rof });
const HELD = [1, 1, 1, 1], PERC = [0, 0, 0, 0], ONE = [1, 1, 1, 1], NOF = [0, 0, 0, 0];

/** fm8.py:102-119, operators numbered from 1 as upstream. */
const OLD_DEF: readonly OldAlg[] = [
  old([[4, 3], [3, 2], [2, 1]], [1], 4, false, 1, HELD, ONE, NOF),
  old([[4, 2], [3, 2], [2, 1]], [1], 4, false, 1, HELD, ONE, NOF),
  old([[4, 1], [3, 2], [2, 1]], [1], 4, false, 1, HELD, ONE, NOF),
  old([[4, 3], [3, 1], [2, 1]], [1], 4, false, 1, HELD, ONE, NOF),
  old([[4, 3], [2, 1]], [1, 3], 4, false, 1, HELD, ONE, NOF),
  old([[4, 1], [4, 2], [4, 3]], [1, 2, 3], 4, false, 1, HELD, ONE, NOF),
  old([[4, 3]], [1, 2, 3], 4, false, 1, HELD, ONE, NOF),
  old([], [1, 2, 3, 4], 4, false, 1, HELD, ONE, NOF),
  old([[2, 1]], [1], 2, true, 1, PERC, ONE, [0, -8, 0, -10]),
  old([[2, 1]], [1], 2, true, 3, PERC, ONE, [0, -6, 0, -8]),
  old([[2, 1], [3, 1], [4, 1]], [1], 4, false, 1, PERC, [1, 1.414, 2.71, 3.49], [0, -4, -4, -4]),
  old([[3, 2], [2, 1]], [1], 3, true, 1, PERC, ONE, [0, -6, -6, 0]),
  old([[2, 1], [4, 3]], [1, 3], 4, false, 1, PERC, [1, 3.5, 2.0, 2.76], [6, 0, 6, 0]),
  old([[2, 1], [3, 1]], [1, 4], 4, false, 1, PERC, [1, 2.76, 5.4, 2.0], [8, 0, -4, 8]),
  old([[2, 1], [4, 3]], [1, 3], 4, false, 1, HELD, [1.0, 1.0, 1.007, 1.007], NOF),
  old([[4, 1], [4, 2], [4, 3]], [1, 2, 3], 4, false, 1, HELD, [0.994, 1.0, 1.006, 1.0], NOF),
];

/** The DX7's 32 (fm8.py:59-76). */
const DX7: readonly Routing[] = [
  [[[6, 5], [5, 4], [4, 3], [2, 1]], [1, 3], [6, 6]], [[[6, 5], [5, 4], [4, 3], [2, 1]], [1, 3], [2, 2]],
  [[[6, 5], [5, 4], [3, 2], [2, 1]], [1, 4], [6, 6]], [[[6, 5], [5, 4], [3, 2], [2, 1]], [1, 4], [4, 6]],
  [[[6, 5], [4, 3], [2, 1]], [1, 3, 5], [6, 6]], [[[6, 5], [4, 3], [2, 1]], [1, 3, 5], [5, 6]],
  [[[6, 5], [5, 3], [4, 3], [2, 1]], [1, 3], [6, 6]], [[[6, 5], [5, 3], [4, 3], [2, 1]], [1, 3], [4, 4]],
  [[[6, 5], [5, 3], [4, 3], [2, 1]], [1, 3], [2, 2]], [[[6, 4], [5, 4], [3, 2], [2, 1]], [1, 4], [3, 3]],
  [[[6, 4], [5, 4], [3, 2], [2, 1]], [1, 4], [6, 6]], [[[6, 3], [5, 3], [4, 3], [2, 1]], [1, 3], [2, 2]],
  [[[6, 3], [5, 3], [4, 3], [2, 1]], [1, 3], [6, 6]], [[[6, 4], [5, 4], [4, 3], [2, 1]], [1, 3], [6, 6]],
  [[[6, 4], [5, 4], [4, 3], [2, 1]], [1, 3], [2, 2]], [[[6, 5], [4, 3], [5, 1], [3, 1], [2, 1]], [1], [6, 6]],
  [[[6, 5], [4, 3], [5, 1], [3, 1], [2, 1]], [1], [2, 2]], [[[6, 5], [5, 4], [4, 1], [3, 1], [2, 1]], [1], [3, 3]],
  [[[6, 5], [6, 4], [3, 2], [2, 1]], [1, 4, 5], [6, 6]], [[[6, 4], [5, 4], [3, 2], [3, 1]], [1, 2, 4], [3, 3]],
  [[[6, 5], [6, 4], [3, 2], [3, 1]], [1, 2, 4, 5], [3, 3]], [[[6, 5], [6, 4], [6, 3], [2, 1]], [1, 3, 4, 5], [6, 6]],
  [[[6, 5], [6, 4], [3, 2]], [1, 2, 4, 5], [6, 6]], [[[6, 5], [6, 4], [6, 3]], [1, 2, 3, 4, 5], [6, 6]],
  [[[6, 5], [6, 4]], [1, 2, 3, 4, 5], [6, 6]], [[[6, 4], [5, 4], [3, 2]], [1, 2, 4], [6, 6]],
  [[[6, 4], [5, 4], [3, 2]], [1, 2, 4], [3, 3]], [[[5, 4], [4, 3], [2, 1]], [1, 3, 6], [5, 5]],
  [[[6, 5], [4, 3]], [1, 2, 3, 5], [6, 6]], [[[5, 4], [4, 3]], [1, 2, 3, 6], [5, 5]],
  [[[6, 5]], [1, 2, 3, 4, 5], [6, 6]], [[], [1, 2, 3, 4, 5, 6], [6, 6]],
];

/** Eight operators, algorithms 49-56 (fm8.py:78-87). */
const DX8: readonly Routing[] = [
  [[[8, 7], [7, 6], [6, 5], [4, 3], [3, 2], [2, 1]], [1, 5], [8, 8]],
  [[[2, 1], [4, 3], [6, 5], [8, 7]], [1, 3, 5, 7], [8, 8]],
  [[[8, 7], [7, 6], [6, 5], [5, 4], [4, 3], [3, 2], [2, 1]], [1], [8, 8]],
  [[[2, 1], [3, 1], [4, 1], [5, 1], [6, 1], [7, 1], [8, 1]], [1], [8, 8]],
  [[], [1, 2, 3, 4, 5, 6, 7, 8], [8, 8]],
  [[[3, 2], [2, 1], [6, 5], [5, 4], [8, 7]], [1, 4, 7], [8, 8]],
  [[[2, 1], [4, 3], [8, 7], [7, 6], [6, 5]], [1, 3, 5], [8, 8]],
  [[[6, 5], [5, 4], [4, 3], [2, 1], [8, 7]], [1, 3, 7], [6, 6]],
];

/** fm8.py:131-137 (alg_entry): N, and the operators heard or modulating. */
function entry(mods: Pairs, car: readonly number[], fb: readonly [number, number] | null): FmAlgorithm {
  const top = Math.max(...mods.flat(), ...car, ...(fb ?? []));
  return {
    n: top <= 4 ? 4 : top <= 6 ? 6 : 8,
    mods: mods.map(([s, d]) => [s - 1, d - 1] as const),
    carriers: car.map((c) => c - 1),
    feedback: fb ? [fb[0] - 1, fb[1] - 1] : null,
    used: [...mods.map(([s]) => s), ...car].reduce((m, o) => m | (1 << (o - 1)), 0),
  };
}

/** 0..15 the 4-operator engine's, 16..47 the DX7's 1..32, 48..55 with eight operators. */
export const FM_ALGORITHMS: readonly FmAlgorithm[] = [
  ...OLD_DEF.map((a) => entry(a.mods, a.car, [a.fb, a.fb])),
  ...DX7.map(([m, c, fb]) => entry(m, c, fb)),
  ...DX8.map(([m, c, fb]) => entry(m, c, fb)),
];

// ── 4 operators -> 8 (fm8.py:155-221; fmeng.py:51-53, :561-571) ──────────────────────────────

const RATIOS = [0.5, 0.71, 1, 1.41, 1.5, 2, 2.5, 3, 3.5, 4, 4.24, 5, 5.5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
const CENTRE = 64;
const VS = [96, 96, 96, 96, 96, 96, 96, 96, 160, 160, 112, 160, 128, 128, 48, 48];
const KS = [2, 2, 2, 2, 2, 2, 2, 0, 0, 0, 0, 0, 3, 3, 2, 2];
const ATK_MS = [0, ...Array.from({ length: 31 }, (_, i) => Math.round(2 * 1500 ** (i / 30)))];
const REL_TAU = Array.from({ length: 64 }, (_, i) => 3 * (8000 / 3) ** (i / 63));
const rateOfSlope = (s: number): number => Math.max(0, Math.min(99, Math.round(6.75 * Math.log2(Math.max(s, 1e-9) / 0.04))));
const ATK2R = ATK_MS.map((ms) => (ms === 0 ? 99 : rateOfSlope((EMAX - FLOOR) / ms / ATT_MUL)));
const REL2R = REL_TAU.map((tau) => rateOfSlope(369.3 / tau));
const RAT256 = RATIOS.map((r) => Math.round(256 * r));
const OLT = Array.from({ length: 128 }, (_, lev) => (lev === 0 ? 0 : Math.max(0, Math.min(99, Math.round(99 + (40 * Math.log10(lev / 127)) / 0.75)))));
const R1 = Math.floor((2 * 128 + 23) / 24);
/** The 4-operator engine's initial parameters (fmeng.py:571, DEFAULTS2). */
export const FM4_DEFAULTS: readonly number[] = [R1, R1, R1, R1, 127, 64, 48, 32, CENTRE, CENTRE, CENTRE, CENTRE, 0, 0, 0, 64];

function ratioCf(x: number): [coarse: number, fine: number] {
  const clampFine = (v: number): number => Math.max(0, Math.min(99, v));
  if (x < 4096) return [0, clampFine(Math.floor(((x - 2048) * 100 + 1024) / 2048))];
  const c = Math.min(31, x >> 12);
  return [c, clampFine(Math.floor(((x - c * 4096) * 100 + c * 2048) / (c * 4096)))];
}

/** A silent held operator at ratio 1: operators 5-8 of a converted patch (fm8.py:178-182). */
function opDefault(out: Uint8Array, at: number): void {
  out.set([99, 99, 99, 60, 99, 99, 99, 0], at);
  out[at + O_BP] = 39;
  out[at + O_CRS] = 1;
  out[at + O_DET] = 7;
}

/** The 4-operator engine's 16 parameters (version 2) as 216 parameters (fm8.py:185-218, byte for byte). */
export function convert4(p16: ArrayLike<number>): Uint8Array {
  const p = (i: number): number => Math.max(0, Math.min(127, p16[i] ?? 0));
  const alg = (p(12) >> 3) & 15;
  const a = OLD_DEF[alg]!;
  const fb = p(13), nz = p(14), rel = p(15);
  const out = new Uint8Array(FM_PLEN);
  const susm = a.sus.reduce((m, s, k) => (s ? m | (1 << k) : m), 0);
  for (let k = 0; k < 4; k++) {
    const b = FM_OPB * k;
    const idx = (p(k) * 24) >> 7;
    const step = (((p(k) * 24) & 127) * 171) >> 12;
    const [crs, fine] = ratioCf((RAT256[idx]! * Math.round(4096 * a.det[k]!)) >> 8);
    out[b + O_CRS] = crs;
    out[b + O_FINE] = fine;
    out[b + O_DET] = Math.min(14, 7 + ((step * 3) >> 1));
    out[b + O_OL] = a.pitch && k === 3 ? 0 : OLT[p(4 + k)]!;
    const r4 = REL2R[Math.max(0, Math.min(63, (rel >> 1) + a.rof[k]!))]!;
    const atk = p(8 + k);
    let r1 = 99, perc = true, rd: number;
    if (atk >= CENTRE) {
      r1 = ATK2R[(atk - CENTRE) >> 1]!;
      perc = !((susm >> k) & 1);
      rd = r4;
    } else rd = REL2R[atk]!;
    out.set([r1, perc ? rd : 99, 99, perc ? Math.min(r4, rd) : r4], b + O_R);
    out.set([99, perc ? 0 : 99, perc ? 0 : 99, 0], b + O_L);
    const carrier = a.car.includes(k + 1);
    out[b + O_KVS] = carrier ? 0 : Math.min(7, Math.round(VS[alg]! / 48));
    out[b + O_BP] = 39;
    out[b + O_RD] = carrier ? 0 : Math.min(99, KS[alg]! * 4);
    out[b + O_RS] = Math.min(7, KS[alg]!);
  }
  for (let k = 4; k < FM_OPS; k++) opDefault(out, FM_OPB * k);
  if (a.pitch) {
    // Operator 4 is the drop: L1 = 50 + its depth, back to 50 at its release.
    const d = Math.min(49, Math.floor((p(7) * 36) / 127));
    out.set([99, REL2R[Math.max(0, Math.min(63, (rel >> 1) + a.rof[3]!))]!, 99, 99, 50 + d, 50, 50, 50], FM_PEG);
  } else out.set([99, 99, 99, 99, 50, 50, 50, 50], FM_PEG);
  out[FM_GLB + G_ALG] = alg;
  out[FM_GLB + G_FB] = fb;
  out[FM_GLB + G_SYNC] = susm === 15 ? 0 : 1;
  out[FM_GLB + G_TRN] = 24;
  out[FM_GLB + G_NZ] = nz;
  out[FM_GLB + G_NZOP] = a.nzop - 1;
  return out;
}

/** A version 1 block's 16 parameters as version 2's (fm8ui.py, c_fmappl; fmeng.py:673-674). */
export function upgradeFm4v1(p16: ArrayLike<number>): number[] {
  const p = Array.from({ length: 16 }, (_, i) => Math.max(0, Math.min(127, p16[i] ?? 0)));
  for (let k = 0; k < 4; k++) {
    p[8 + k] = CENTRE + (p[8 + k]! >> 1);
    p[k] = Math.floor(((((p[k]! * 24) >> 7) << 7) + 23) / 24);
  }
  p[13] = Math.floor(Math.sqrt(p[13]! * 128));
  return p;
}

/** Keeps a damaged record from indexing past a table (the ranges of fm8.py:232-235). */
function limit(src: ArrayLike<number>): Uint8Array {
  const P = new Uint8Array(FM_PLEN);
  for (let i = 0; i < FM_PLEN; i++) P[i] = src[i] ?? 0;
  const cap = (at: number, max: number): void => { if (P[at]! > max) P[at] = max; };
  for (let k = 0; k < FM_OPS; k++) {
    const b = FM_OPB * k;
    for (let i = 0; i <= O_RD; i++) cap(b + i, 99);
    cap(b + O_RS, 7); cap(b + O_KVS, 7); cap(b + O_OL, 99); cap(b + O_CRS, 31); cap(b + O_FINE, 99); cap(b + O_DET, 14);
  }
  for (let i = 0; i < 8; i++) cap(FM_PEG + i, 99);
  cap(FM_GLB + G_ALG, FM_ALGORITHMS.length - 1);
  cap(FM_GLB + G_FB, 127);
  cap(FM_GLB + G_TRN, 48);
  cap(FM_GLB + G_NZ, 127);
  P[FM_GLB + G_NZOP]! &= 7;
  return P;
}

/**
 * The parameters a patch plays, as the device applies one (fm8ui.py, c_fmappl): a version 1 / 2 block is
 * converted; otherwise the 8-operator record; with neither, the initial sound.
 */
export function fmParams(patch: OwnPatch, fm8: Fm8Record | null): Uint8Array {
  const f = patch.fm;
  if (f.state === "ok" && (f.version === 1 || f.version === 2)) return convert4(f.version === 1 ? upgradeFm4v1(f.params) : f.params);
  if (fm8?.state === "ok") return limit(fm8.params);
  return convert4(FM4_DEFAULTS);
}
