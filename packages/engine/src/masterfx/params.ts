// CIRCUIT-HACKS Master FX: what each knob value means, as the RC4.x builds compute it. Ported from
// circuit-hacks-rc (MIT, (c) 2026 Ghillermo; paths below are in that repository).
// Pure: the worklet bundle imports it.
export const FS = 48_000;

/** The five knob sets (K1–K4 each), in the order the project stores them (tools/fxsess.py:298; build_sc17.py:584 SETMAP). */
export const SET_GATER = 0, SET_FILTER = 1, SET_DIGITISE = 2, SET_PHASER = 3, SET_GLITCH = 4;
/** Effect bits of pads 1–6 (build_sc17.py:585 FXBITS; pads 2 and 3 are the filter's low and high pass). */
export const PAD_GATER = 0, PAD_LOWPASS = 1, PAD_HIGHPASS = 2, PAD_DIGITISE = 3, PAD_PHASER = 4, PAD_GLITCH = 5;
export const SETMAP: readonly number[] = [SET_GATER, SET_FILTER, SET_FILTER, SET_DIGITISE, SET_PHASER, SET_GLITCH];
export const PAD_NAMES: readonly string[] = ["Gater", "Auto-Filter low pass", "Auto-Filter high pass", "Digitise", "Phaser", "Glitch"];
export const SET_KNOB_NAMES: readonly (readonly string[])[] = [
  ["Division", "Depth", "Width", "Smoothing"],
  ["Speed", "Depth", "Resonance", "Centre"],
  ["Sample rate", "Bits", "Delay throw", "Envelope"],
  ["Speed", "Depth", "Feedback", "Mix"],
  ["Speed", "Repeat", "Delay", "Chaos / overload"],
];
export const GESTURE_KNOB_NAMES: readonly string[] = ["Moves", "Kind", "Stop time", "Start time"];

/**
 * The knobs' defaults in the release candidates (build_sc17.py:586, then use_lfosync :375-376 for the
 * LFO rates, build_sc39_8 / build_sc39_9 for Digitise K3 / K4 and the Glitch).
 */
export const DEFAULT_KNOBS: readonly number[] = [80, 127, 64, 40, 26, 100, 40, 64, 60, 64, 100, 64, 84, 100, 64, 64, 127, 127, 0, 0];
/** The mechanical gesture's knobs (build_sc17.py:321 MECH_DEF). */
export const DEFAULT_GESTURE: readonly number[] = [40, 0, 60, 30];

const exp2 = (x: number): number => 2 ** x;
const q = (x: number): number => Math.max(-1, Math.min(1 - 2 ** -23, Math.round(x * 2 ** 23) / 2 ** 23));

// build_sc17.py:606-633 tables()
export const gaterDivision = (k: number): number => [1, 2, 4, 8, 16, 32][Math.floor((k * 6) / 128)]!;
/** Per-sample smoothing coefficient of the gate. */
export const gaterSmooth = (k: number): number => q(Math.min(0.999, 0.5 * exp2((-k / 127) * 9)));
/** Gate level while closed (K2 = depth). */
export const gaterFloor = (k: number): number => q(((127 - k) / 127) * 0.999);
/** Open share of the period, in 128ths (build_sc17.py:1066). */
export const gaterDuty = (k: number): number => Math.floor((k * 112) / 127) + 8;
export const filterFreq = (i: number): number => q(Math.min(0.9, 2 * Math.sin((Math.PI * 40 * exp2((i / 127) * Math.log2(7500 / 40))) / FS)));
export const filterQ = (k: number): number => q(Math.min(0.999, 1 - (k / 127) * 0.92));
/** Free LFO period, ms: 20 s .. 100 ms. */
export const freePeriodMs = (i: number): number => Math.trunc(20000 * exp2((-i / 127) * Math.log2(200)));
export const phaserCoeff = (i: number): number => {
  const t = Math.tan((Math.PI * 100 * exp2((i / 127) * Math.log2(6000 / 100))) / FS);
  return q((t - 1) / (t + 1));
};
export const phaserFeedback = (k: number): number => q((k / 127) * 0.85);
export const phaserMix = (k: number): number => q(Math.min(0.999, k / 127));
export const digitiseHold = (k: number): number => Math.max(1, Math.round(1 + (k / 127) ** 2 * 31));
/** Low bits (of 24) Digitise clears. */
export const digitiseShift = (k: number): number => Math.floor((k * 21) / 127);

/** Synced LFO divisions in sequencer ticks, 24 to a quarter (tools/lfosync.py:27). */
export const LFO_DIVISIONS: readonly number[] = [4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512, 768];
export const LFO_DIVISION_NAMES: readonly string[] = ["1/16T", "1/16", "1/8T", "1/8", "1/4T", "1/4", "1/2T", "1/2", "1 bar T", "1 bar", "2 bars T", "2 bars", "4 bars T", "4 bars", "8 bars T", "8 bars"];
/** K1 of the Auto-Filter and Phaser: 64–127 a free rate, below 64 a tempo division (build_sc17.py use_lfosync). */
export function lfoRate(k: number): { free: number } | { division: number } {
  return k >= 64 ? { free: freePeriodMs((k - 64) * 2) } : { division: (63 - k) >> 2 };
}
/** The LFO's triangle 0..127 (0 at the start) `ms` into a period (build_sc17.py:1003-1011 c_tri). */
export function mfxTriangle(ms: number, periodMs: number): number {
  const p = Math.max(1, periodMs);
  const x = Math.floor(((((Math.floor(ms) % p) + p) % p) * 256) / p);
  return x < 128 ? x : 255 - x;
}
/** centre - depth/2 + tri × depth / 127, kept in 0..127 (build_sc17.py:1013-1019 c_cut). */
export function lfoSweep(tri: number, centre: number, depth: number): number {
  return Math.max(0, Math.min(127, Math.floor((tri * depth) / 127) + centre - (depth >> 1)));
}

/** Glitch segment size table, samples: 5 ms .. 500 ms, played twice (tools/granular_dsp.py:274). */
export const glitchSize = (k: number): number => Math.round(240 * 100 ** (k / 127));

/** Digitise K4 off the middle: how much of K1 / K2 applies (0..127) `ms` after it came on (build_sc17.py:1025-1041 c_digenv). */
export function digitiseEnvelope(k4: number, ms: number): number | null {
  const d = k4 - 64;
  if (d === 0) return null;
  const x = Math.min(127, Math.floor((Math.min(0x7fff, Math.max(0, Math.floor(ms))) * 127) / (d * d + 20)));
  return d > 0 ? 127 - x : x;
}

/** The speed of each quarter of a movement of the tear scratch (build_sc17.py:282). */
const TEAR: readonly number[] = [127, 50, -90, -127];
/** One kind's speed -127..127 at y (1 → 0 of the gesture) and place p of the movement (build_sc17.py:1199-1215 mk_shape). */
function gestureShape(kind: number, y: number, p: number): number {
  if (kind === 0) return y;
  if (kind === 1) return ((Math.abs(2 * p - 127) * 2 - 127) * y) >> 7;
  if (kind === 2) return (TEAR[p >> 5]! * y) >> 7;
  if (kind === 3) return -((y * y) >> 7);
  return y === 0 ? 0 : 127;
}

export const gestureTimeMs = (k: number): number => 20 + ((k * k) >> 2);

/**
 * The mechanical gesture at place x (0 start of the stop .. 127 stopped) with its knobs: what it gives
 * the Glitch engine as K1 (speed) and K2 (repeat) (build_sc17.py:1243-1267 c_mechtick).
 */
export function gestureValues(x: number, knobs: readonly number[]): { speed: number; repeat: number } {
  const y = 127 - x;
  const p = (x * ((knobs[0]! >> 4) + 1)) & 127;
  const mix = knobs[1]! << 2, kind = mix >> 7, w = mix & 127;
  const v = (gestureShape(kind, y, p) * (128 - w) + gestureShape(kind + 1, y, p) * w) >> 7;
  const speed = Math.max(1, Math.min(127, ((v * 63 + 64) >> 7) + 64));
  let repeat = 127;
  if (kind >= 3) repeat = Math.max(1, Math.min(127, ((((y * y) >> 7) - 127) * w >> 7) + 127));
  return { speed, repeat };
}
