// Which built-in sound MIDI 1 and MIDI 2 play on the preview. An app setting, not part of the
// project: the .ncs has no field for it, and project bytes are kept as they are.
import { useCallback, useState } from "react";
import { isPreviewPresetId, presetPatchBytes, type PreviewPresetId } from "@circuit-desk/patch";
import { remember, remembered } from "./storage.ts";

/** MIDI 1's sound, then MIDI 2's. */
export type MidiSounds = readonly [PreviewPresetId, PreviewPresetId];

export const DEFAULT_MIDI_SOUNDS: MidiSounds = ["keys", "bass"];
const KEY = "circuit-desk.midi-sounds";

/** The stored choice; anything missing or unknown takes that track's default. */
export function parseMidiSounds(stored: string | null): MidiSounds {
  let v: unknown = null;
  try { v = JSON.parse(stored ?? "null"); } catch { /* defaults */ }
  const at = (k: 0 | 1): PreviewPresetId => { const x: unknown = Array.isArray(v) ? v[k] : null; return isPreviewPresetId(x) ? x : DEFAULT_MIDI_SOUNDS[k]; };
  return [at(0), at(1)];
}

/** The two patches, in track order (MIDI 1, MIDI 2). */
export const midiPatches = (s: MidiSounds): [Uint8Array, Uint8Array] => [presetPatchBytes(s[0]), presetPatchBytes(s[1])];

export function useMidiSounds() {
  const [sounds, setSounds] = useState<MidiSounds>(() => parseMidiSounds(remembered(KEY)));
  const choose = useCallback((track: 1 | 2, id: PreviewPresetId): void => {
    setSounds((cur) => {
      const next: MidiSounds = track === 1 ? [id, cur[1]] : [cur[0], id];
      remember(KEY, JSON.stringify(next));
      return next;
    });
  }, []);
  return { sounds, choose };
}
