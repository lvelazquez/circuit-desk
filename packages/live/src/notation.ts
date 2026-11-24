// Producer Pal's bar|beat notation for notes, lengths and clip envelopes, from ticks.
// Grammar: producer-pal v2.5.0 dev/specs/barbeat/README.md and dev/specs/envelope-notation.md
// (github.com/adamjmurray/producer-pal). The note lines match producer-pal-audio's live.py, which
// has been run against a real Producer Pal. Meter: the Circuit is 4/4, so a beat is a quarter note.
import type { MidiNote } from "@circuit-desk/export";

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;
const BEATS_PER_BAR = 4;

/** Producer Pal's pitch names: C3 = MIDI 60. */
export function pitchName(key: number): string {
  return `${NOTE_NAMES[key % 12]}${Math.floor(key / 12) - 2}`;
}

/** A number with at most 6 decimals and no trailing zeros. */
export function decimal(x: number): string {
  const s = x.toFixed(6).replace(/\.?0+$/, "");
  return s === "-0" || s === "" ? "0" : s;
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/** Ticks from the clip start as `bar|beat` (1-based), e.g. 720 at 480 PPQ → `1|2.5`. */
export function position(ticks: number, ppq: number): string {
  const beats = ticks / ppq;
  const bar = Math.floor(beats / BEATS_PER_BAR + 1e-9);
  return `${bar + 1}|${decimal(1 + beats - bar * BEATS_PER_BAR)}`;
}

/** A length in ticks as a note value, a fraction of a whole note: 120 at 480 PPQ → `n/16`. */
export function noteValue(ticks: number, ppq: number): string {
  const t = Math.max(1, Math.round(ticks)), whole = ppq * BEATS_PER_BAR, g = gcd(t, whole);
  const num = t / g, den = whole / g;
  return num === 1 ? `n/${den}` : `n${num}/${den}`;
}

/** A clip length: whole bars as `4bar`, otherwise bars plus a note value (`1bar+n/4`) or a note value. */
export function clipLength(ticks: number, ppq: number): string {
  const bar = ppq * BEATS_PER_BAR, bars = Math.floor(ticks / bar), rest = ticks - bars * bar;
  if (!rest) return `${bars}bar`;
  return bars ? `${bars}bar+${noteValue(rest, ppq)}` : noteValue(rest, ppq);
}

/**
 * Notes as bar|beat text, one note per line with its velocity and length stated each time (the
 * notation is stateful; restating keeps every line independent of the one before).
 */
export function notesText(notes: readonly Pick<MidiNote, "tick" | "dur" | "pitch" | "velocity">[], ppq: number): string {
  return [...notes]
    .sort((a, b) => a.tick - b.tick || a.pitch - b.pitch)
    .map((n) => `v${Math.min(127, Math.max(1, n.velocity))} ${noteValue(n.dur, ppq)} ${pitchName(n.pitch)} ${position(n.tick, ppq)}`)
    .join("\n");
}

/** One envelope point: ticks from the clip start, and Live's raw parameter value. */
export interface EnvelopePoint { tick: number; value: number }

/**
 * A stepped envelope (the Circuit's automation holds each value until the next): points joined by
 * `_`, "hold, then jump". Producer Pal replaces the parameter's whole envelope with it.
 */
export function envelopeText(points: readonly EnvelopePoint[], ppq: number): string {
  return [...points].sort((a, b) => a.tick - b.tick).map((p) => `${position(p.tick, ppq)} ${decimal(Math.round(p.value * 1e4) / 1e4)}`).join(" _ ");
}
