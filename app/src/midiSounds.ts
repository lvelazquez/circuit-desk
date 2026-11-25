// What MIDI 1 and MIDI 2 play on the preview. App settings, not part of the project: the .ncs has no
// field for them, and project bytes are kept as they are.
//   official firmware: one of the built-in Nova presets (those tracks drive external gear);
//   CIRCUIT-HACKS: the project's own synth when it saves one, else a CIRCUIT-HACKS example patch.
import { useCallback, useMemo, useState } from "react";
import { isPreviewPresetId, presetPatchBytes, type PreviewPresetId } from "@circuit-desk/patch";
import { hacksPatch } from "@circuit-desk/patch/hacks";
import { remember, remembered } from "./storage.ts";

/** MIDI 1's sound, then MIDI 2's. */
export type MidiSounds = readonly [PreviewPresetId, PreviewPresetId];
/** "project" (the project's own synth, or the default patch when it saves none) or an example patch's id. */
export type HacksChoice = string;
export type HacksChoices = readonly [HacksChoice, HacksChoice];

export interface MidiSetting {
  sounds: MidiSounds;
  hacks: HacksChoices;
  /** The firmware chosen is CIRCUIT-HACKS: `hacks` applies, `sounds` does not. */
  circuitHacks: boolean;
}

export const DEFAULT_MIDI_SOUNDS: MidiSounds = ["keys", "bass"];
/** MIDI 1 an electric piano, MIDI 2 a bass. */
export const DEFAULT_HACKS_PATCHES: HacksChoices = ["ch34", "ch01"];
export const PROJECT_CHOICE = "project";
const KEY = "circuit-desk.midi-sounds", HACKS_KEY = "circuit-desk.hacks-sounds";

function pair<T extends string>(stored: string | null, valid: (x: unknown) => x is T, fallback: readonly [T, T]): readonly [T, T] {
  let v: unknown = null;
  try { v = JSON.parse(stored ?? "null"); } catch { /* defaults */ }
  const at = (k: 0 | 1): T => { const x: unknown = Array.isArray(v) ? v[k] : null; return valid(x) ? x : fallback[k]; };
  return [at(0), at(1)];
}

/** The stored choice; anything missing or unknown takes that track's default. */
export const parseMidiSounds = (stored: string | null): MidiSounds => pair(stored, isPreviewPresetId, DEFAULT_MIDI_SOUNDS);
const isHacksChoice = (x: unknown): x is string => x === PROJECT_CHOICE || (typeof x === "string" && hacksPatch(x) !== null);
export const parseHacksChoices = (stored: string | null): HacksChoices => pair(stored, isHacksChoice, [PROJECT_CHOICE, PROJECT_CHOICE]);

/** The two Nova patches, in track order (MIDI 1, MIDI 2). */
export const midiPatches = (s: MidiSounds): [Uint8Array, Uint8Array] => [presetPatchBytes(s[0]), presetPatchBytes(s[1])];

export interface OwnRecord { pad: number[]; fm8: number[] | null }
export interface OwnChoice {
  pad: Uint8Array;
  fm8: Uint8Array | null;
  /** Shown to the user. */
  name: string;
  fromProject: boolean;
}

/** What track `k` (0 = MIDI 1) plays under CIRCUIT-HACKS, given what the project stores for it. */
export function ownChoice(k: 0 | 1, choice: HacksChoice, record: OwnRecord | null): OwnChoice {
  if (choice === PROJECT_CHOICE && record) {
    return { pad: Uint8Array.from(record.pad), fm8: record.fm8 ? Uint8Array.from(record.fm8) : null, name: "project's own synth", fromProject: true };
  }
  const p = hacksPatch(choice) ?? hacksPatch(DEFAULT_HACKS_PATCHES[k]!)!;
  return { pad: p.pad, fm8: p.fm8, name: p.name, fromProject: false };
}

export function useMidiSounds(circuitHacks: boolean) {
  const [sounds, setSounds] = useState<MidiSounds>(() => parseMidiSounds(remembered(KEY)));
  const [hacks, setHacks] = useState<HacksChoices>(() => parseHacksChoices(remembered(HACKS_KEY)));
  const choose = useCallback((track: 1 | 2, id: PreviewPresetId): void => {
    setSounds((cur) => {
      const next: MidiSounds = track === 1 ? [id, cur[1]] : [cur[0], id];
      remember(KEY, JSON.stringify(next));
      return next;
    });
  }, []);
  const chooseHacks = useCallback((track: 1 | 2, id: HacksChoice): void => {
    setHacks((cur) => {
      const next: HacksChoices = track === 1 ? [id, cur[1]] : [cur[0], id];
      remember(HACKS_KEY, JSON.stringify(next));
      return next;
    });
  }, []);
  const setting = useMemo<MidiSetting>(() => ({ sounds, hacks, circuitHacks }), [sounds, hacks, circuitHacks]);
  return { setting, choose, chooseHacks };
}
