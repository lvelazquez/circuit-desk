// Per-track MIDI settings, an app preference (never stored in the .ncs): the channel (1–16) each of
// the 8 tracks plays on over MIDI and in exports, and the note each drum track plays. "For the
// Circuit" is the device's defaults (packages/export DEFAULT_CHANNELS and DEFAULT_DRUM_NOTES,
// checked in midiMap.test.ts); "Custom" is the user's map, remembered between launches.
import { remember, remembered } from "./storage.ts";

export interface MidiMap {
  /** 1–16, Synth 1, Synth 2, MIDI 1, MIDI 2, Drum 1–4. */
  channels: number[];
  /** 0–127, Drum 1–4. */
  drumNotes: number[];
}

/** The Circuit Tracks' defaults: Synth 1–2 on 1–2, MIDI 1–2 on 3–4, drums on 10 at C4, D4, E4, F4. */
export const CIRCUIT_MAP: Readonly<MidiMap> = Object.freeze({ channels: [1, 2, 3, 4, 10, 10, 10, 10], drumNotes: [60, 62, 64, 65] });

const MAP_KEY = "circuit-desk.midi-map";

const whole = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/** A stored map, or the Circuit's when there is none or it is not a valid map. */
export function parseMidiMap(text: string | null): MidiMap {
  try {
    const m = JSON.parse(text ?? "null") as Partial<MidiMap> | null;
    if (m && Array.isArray(m.channels) && m.channels.length === 8 && m.channels.every((c) => whole(c, 1, 16))
      && Array.isArray(m.drumNotes) && m.drumNotes.length === 4 && m.drumNotes.every((n) => whole(n, 0, 127))) {
      return { channels: [...m.channels], drumNotes: [...m.drumNotes] };
    }
  } catch { /* not JSON: the defaults */ }
  return { channels: [...CIRCUIT_MAP.channels], drumNotes: [...CIRCUIT_MAP.drumNotes] };
}

export const loadMidiMap = (): MidiMap => parseMidiMap(remembered(MAP_KEY));
export const saveMidiMap = (m: MidiMap): void => remember(MAP_KEY, JSON.stringify(m));

export const sameMap = (a: MidiMap, b: Readonly<MidiMap>): boolean =>
  a.channels.every((c, i) => c === b.channels[i]) && a.drumNotes.every((n, i) => n === b.drumNotes[i]);

/** The map with one track's channel (track 0–7) or one drum's note (drum 0–3) changed. */
export function withChannel(m: MidiMap, track: number, channel: number): MidiMap {
  return { ...m, channels: m.channels.map((c, i) => (i === track ? channel : c)) };
}
export function withDrumNote(m: MidiMap, drum: number, note: number): MidiMap {
  return { ...m, drumNotes: m.drumNotes.map((n, i) => (i === drum ? note : n)) };
}
