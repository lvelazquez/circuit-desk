// Curves and constants of the own-synth preview: knob value -> seconds, Hz, semitones, levels.
//
// Values ported from circuit-hacks-rc (MIT, (c) 2026 Ghillermo); each cites file:line under tools/.
// "estimate" marks what upstream does not say. Where the builders stack options, the newest one wins.

/** Control rate: the device updates its parameters every 32 samples (drums_dsp.py:46). */
export const BLOCK = 32;

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

// ── Type knobs ───────────────────────────────────────────────────────────────────────────────

/** Codes 13, 16 and 32: seven zones over 0..127; the type is 7p >> 7, the position inside it 7p & 127 (vcf21.py:429-432). */
export function zoneType(p: number): number {
  return (7 * Math.floor(clamp(p, 0, 127))) >> 7;
}
export function zonePosition(p: number): number {
  return (7 * Math.floor(clamp(p, 0, 127))) & 127;
}

// ── Ranges ───────────────────────────────────────────────────────────────────────────────────

/**
 * LFO → level (code 12) and envelope → level (code 15) are signed on the current builds: -64..63 =
 * -1..+1, 0 = no send, negative inverted (vcf21_dsp.py BISEND, build_sc22.py:21-22; make_examples.py
 * BIPOLAR). OWN_PARAMS still lists them as 0..127, so the preview takes their range from here.
 */
export const isSignedSend = (code: number): boolean => code === 12 || code === 15;
export const SEND_UNIT = 64;

// ── Envelope ─────────────────────────────────────────────────────────────────────────────────

/** Linear attack, seconds; 0 = instant (drums2_dsp.py:90, :103-106; vcf21_dsp.py:873, :879). */
export function attackSeconds(atk: number): number {
  const v = Math.floor(clamp(atk, 0, 127));
  return v === 0 ? 0 : (((v >> 1) + 1) / 64) * 0.25;
}
/** Time constant of the exponential decay: 40 ms, doubling every 12 table steps (drums2_dsp.py:90, :107; vcf21_dsp.py:889). */
export function decayTau(dec: number): number {
  return 0.04 * 2 ** ((Math.floor(clamp(dec, 0, 127)) >> 1) / 12);
}
/** Release 0 is a plain gate of about 2 ms (vcf21_dsp.py:748-752, :891-895). */
export function releaseTau(rel: number): number {
  return Math.floor(rel) <= 0 ? 0.002 : decayTau(rel);
}
/** A release below this is idle (vcf21_dsp.py:907). */
export const ENV_FLOOR = 1 / 256;

// ── Pitch ────────────────────────────────────────────────────────────────────────────────────

export const noteHz = (n: number): number => 440 * 2 ** ((n - 69) / 12);

/** OSC 2's TUNE (code 27) as a ratio to its note (vcf21.py:385-392). */
export function osc2Ratio(v: number): number {
  const k = Math.round(clamp(v, -64, 63));
  if (k === 0) return 1;
  if (k < 0) return k >= -32 ? 0.5 : 0.25;
  return 2 + Math.floor(((k - 1) * 30) / 63);
}

/** Glide time constant, 2 ms .. 2 s; 0 = no glide (vmode.py:76-81). */
export function glideTau(g: number): number {
  return g <= 0 ? 0 : 0.002 * 1000 ** ((Math.min(127, g) - 1) / 126);
}

/** Offset in semitones of the outermost unison voices: 127 = 50 cents (poly.py:53). */
export const detuneSemitones = (d: number): number => (clamp(d, 0, 127) * 258) / 65536;

/** What a patch without a voice block gets: poly, and the device's initial times (poly.py DEFMODE note, vmode.py:49). */
export const VOICE_DEFAULT = { mode: 3, glide: 48, detune: 40 } as const;

// ── Levels ───────────────────────────────────────────────────────────────────────────────────

/** Each voice's level by the voices sounding: sqrt(2 / n) from three on (poly.py:158-165). */
export const chordLevel = (n: number): number => (n <= 2 ? 1 : Math.sqrt(2 / n));

/** VCA GAIN: 64 is unity, above it up to x7.9 (vcf21_dsp.py:1044-1047). */
export function vcaGain(gain: number): number {
  const g = clamp(gain, 0, 127);
  return g < 64 ? g / 64 : 1 + ((g - 64) * 7) / 64;
}

/** The device's oscillators write at half scale (vcf21_dsp.py:702); sources write -1..1. */
export const SOURCE_LEVEL = 0.5;

/** Fades, seconds: a stolen voice (poly.py:15-17) and a voice turned off by its note-off (poly.py:17). */
export const STEAL_FADE = 0.002;
export const OFF_FADE = 32 / 48000;

// ── LFO ──────────────────────────────────────────────────────────────────────────────────────

/** Synced divisions in sequencer ticks, 24 a quarter note (lfosync.py:36). */
export const LFO_DIVS: readonly number[] = [4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512, 768];

/** Free rate for LRATE >= 0: TLFO[2v], 0.1..20 Hz (drums_dsp.py:53; drums2_dsp.py:217-220). */
export const lfoFreeHz = (lrate: number): number => 0.1 * 200 ** (clamp(2 * lrate, 0, 127) / 127);
/** Ticks per cycle for LRATE < 0, from the centre outwards, 4 knob steps a division (lfosync.py, module docstring). */
export function lfoSyncTicks(lrate: number): number {
  return LFO_DIVS[clamp((Math.ceil(-lrate) - 1) >> 2, 0, 15)]!;
}

// ── Filter ───────────────────────────────────────────────────────────────────────────────────

/** The 64-step cutoff table, 30 Hz .. 7 kHz (drums_dsp.py:42, :54). */
export const cutoffHz = (index: number): number => 30 * (7000 / 30) ** (clamp(index, 0, 63) / 63);

/** Resonance 0..127 -> Q: damping/2 runs from 0.7071 to 0.05 (drums_dsp.py:41, :61). */
export function resonanceQ(res: number): number {
  return 1 / (2 * (0.7071 - (clamp(res, 0, 127) / 127) * (0.7071 - 0.05)));
}

// ── Effects ──────────────────────────────────────────────────────────────────────────────────

/** Comb feedback share at full amount and the chorus delay in samples at 48 kHz (vcf21_dsp.py:1795-1813, :53). */
export const COMB_MIX = 0.875;
export const CHORUS_CENTRE = 512 * (0x466666 / 0x800000);
export const CHORUS_DEPTH = 512 * (0x2ccccc / 0x800000);

// ── Modulation matrix ────────────────────────────────────────────────────────────────────────

/** Amount 0..16 of a zone step 0..15: the first step is the destination with no amount (modmx.py:292-294, use_zero). */
export const matrixAmount = (step: number): number => (35 * step) >> 5;
/** LFO 2 free rate for the upper half 0..15 of a shape zone (modmx.py:233 lfoinc, :148-149 of c_mxupd). */
export const lfo2FreeHz = (r: number): number => 0.05 * 400 ** ((2 * r + 1) / 31);
/** Envelope 2 attack and decay in ms (modmx.py ATK_MS, `decms`). */
export const ENV2_ATTACK_MS: readonly number[] = [0, 30, 150, 600];
export const decayMs = (d: number): number => Math.round(20 * 200 ** ((d & 31) / 31));
export const STEP_RANDOM_STEPS: readonly number[] = [1, 2, 4, 8, 16];
/** Matrix parameters of a patch without them: LFO 2 triangle about 1 Hz, env 2, drum 1, one step (modmx.py use_sync). */
export const MATRIX_PARAM_DEFAULTS: readonly number[] = [24, 16, 16, 0];

// ── Noise ────────────────────────────────────────────────────────────────────────────────────

/** The device's 24-bit generator: s = (s x K + C) mod 2^24 (vcf21_dsp.py:74). */
export const lcgNext = (s: number): number => (Math.imul(s, 0x0343fd) + 0x269ec3) & 0xffffff;
/** A generator state as -1..1. */
export const lcgValue = (s: number): number => ((s << 8) >> 8) / 0x800000;
