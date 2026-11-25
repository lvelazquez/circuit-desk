// What MIDI 1 and MIDI 2 play on the preview. App settings, not part of the project: the .ncs has no
// field for them, and project bytes are kept as they are.
//   official firmware: a built-in Nova preset or a synth patch of the project's pack (those tracks
//   drive external gear);
//   CIRCUIT-HACKS: the project's own synth when it saves one, else a CIRCUIT-HACKS example patch.
import { useCallback, useEffect, useMemo, useState } from "react";
import { isPreviewPresetId, presetPatchBytes, type PreviewPresetId } from "@circuit-desk/patch";
import { hacksPatch } from "@circuit-desk/patch/hacks";
import { call } from "./desk.ts";
import { remember, remembered } from "./storage.ts";

/** A built-in preset, or a synth patch of the project's pack by its place: "pack:<bank>:<record>" (0-based). */
export type MidiSoundId = PreviewPresetId | `pack:${number}:${number}`;
/** MIDI 1's sound, then MIDI 2's. */
export type MidiSounds = readonly [MidiSoundId, MidiSoundId];
/** The pack patches the two choices name, as read from this project's pack; null for a preset or a missing patch. */
export type PackBytes = readonly [Uint8Array | null, Uint8Array | null];
/** "project" (the project's own synth, or the default patch when it saves none) or an example patch's id. */
export type HacksChoice = string;
export type HacksChoices = readonly [HacksChoice, HacksChoice];

export interface MidiSetting {
  sounds: MidiSounds;
  packBytes: PackBytes;
  hacks: HacksChoices;
  /** The firmware chosen is CIRCUIT-HACKS: `hacks` applies, `sounds` does not. */
  circuitHacks: boolean;
  /** A release build: no 8-operator FM, so those example patches are not offered or played. */
  releaseBuild: boolean;
}

export const DEFAULT_MIDI_SOUNDS: MidiSounds = ["keys", "bass"];
/** MIDI 1 a lead, MIDI 2 a bass: both oscillator patches, which every build plays. */
export const DEFAULT_HACKS_PATCHES: HacksChoices = ["ch08", "ch01"];
export const PROJECT_CHOICE = "project";
const KEY = "circuit-desk.midi-sounds", HACKS_KEY = "circuit-desk.hacks-sounds";

function pair<T extends string>(stored: string | null, valid: (x: unknown) => x is T, fallback: readonly [T, T]): readonly [T, T] {
  let v: unknown = null;
  try { v = JSON.parse(stored ?? "null"); } catch { /* defaults */ }
  const at = (k: 0 | 1): T => { const x: unknown = Array.isArray(v) ? v[k] : null; return valid(x) ? x : fallback[k]; };
  return [at(0), at(1)];
}

export const packSoundId = (bank: number, record: number): MidiSoundId => `pack:${bank}:${record}`;

export function parsePackSound(id: string): { bank: number; record: number } | null {
  const m = /^pack:(\d{1,2}):([0-7])$/.exec(id);
  return m ? { bank: Number(m[1]), record: Number(m[2]) } : null;
}

export const isMidiSoundId = (x: unknown): x is MidiSoundId => isPreviewPresetId(x) || (typeof x === "string" && parsePackSound(x) !== null);

/** The stored choice; anything missing or unknown takes that track's default. */
export const parseMidiSounds = (stored: string | null): MidiSounds => pair(stored, isMidiSoundId, DEFAULT_MIDI_SOUNDS);
const isHacksChoice = (x: unknown): x is string => x === PROJECT_CHOICE || (typeof x === "string" && hacksPatch(x) !== null);
export const parseHacksChoices = (stored: string | null): HacksChoices => pair(stored, isHacksChoice, [PROJECT_CHOICE, PROJECT_CHOICE]);

const NO_PACK: PackBytes = [null, null];

/** The two Nova patches, in track order (MIDI 1, MIDI 2). A pack choice without its patch plays that track's default. */
export function midiPatches(s: MidiSounds, pack: PackBytes = NO_PACK): [Uint8Array, Uint8Array] {
  const at = (k: 0 | 1): Uint8Array => {
    const id = s[k];
    return isPreviewPresetId(id) ? presetPatchBytes(id) : pack[k] ?? presetPatchBytes(DEFAULT_MIDI_SOUNDS[k] as PreviewPresetId);
  };
  return [at(0), at(1)];
}

/** Reads the chosen pack patches from the open project's pack. */
function usePackBytes(projectId: string | null, sounds: MidiSounds): PackBytes {
  const key = `${projectId} ${sounds[0]} ${sounds[1]}`;
  const [loaded, setLoaded] = useState<{ key: string; bytes: PackBytes } | null>(null);
  useEffect(() => {
    if (!projectId || !sounds.some((id) => parsePackSound(id))) return;
    let live = true;
    const read = async (id: MidiSoundId): Promise<Uint8Array | null> => {
      const at = parsePackSound(id);
      // A project outside a pack, or a pack without that patch: the default plays, and the picker says so.
      return at ? call("packPatch", projectId, at.bank, at.record).then((b) => Uint8Array.from(b), () => null) : null;
    };
    void Promise.all([read(sounds[0]), read(sounds[1])]).then((bytes) => { if (live) setLoaded({ key, bytes: [bytes[0]!, bytes[1]!] }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return loaded?.key === key ? loaded.bytes : NO_PACK;
}

export interface OwnRecord { pad: number[]; fm8: number[] | null }
export interface OwnChoice {
  pad: Uint8Array;
  fm8: Uint8Array | null;
  /** Shown to the user. */
  name: string;
  fromProject: boolean;
}

/** What track `k` (0 = MIDI 1) plays under CIRCUIT-HACKS, given what the project stores for it. */
export function ownChoice(k: 0 | 1, choice: HacksChoice, record: OwnRecord | null, releaseBuild = false): OwnChoice {
  if (choice === PROJECT_CHOICE && record) {
    return { pad: Uint8Array.from(record.pad), fm8: record.fm8 ? Uint8Array.from(record.fm8) : null, name: "project's own synth", fromProject: true };
  }
  const picked = hacksPatch(choice);
  const p = picked && !(releaseBuild && picked.engine === "fm") ? picked : hacksPatch(DEFAULT_HACKS_PATCHES[k]!)!;
  return { pad: p.pad, fm8: p.fm8, name: p.name, fromProject: false };
}

export function useMidiSounds(circuitHacks: boolean, releaseBuild: boolean, projectId: string | null) {
  const [sounds, setSounds] = useState<MidiSounds>(() => parseMidiSounds(remembered(KEY)));
  const [hacks, setHacks] = useState<HacksChoices>(() => parseHacksChoices(remembered(HACKS_KEY)));
  const choose = useCallback((track: 1 | 2, id: MidiSoundId): void => {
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
  const packBytes = usePackBytes(projectId, sounds);
  const setting = useMemo<MidiSetting>(() => ({ sounds, packBytes, hacks, circuitHacks, releaseBuild }), [sounds, packBytes, hacks, circuitHacks, releaseBuild]);
  return { setting, choose, chooseHacks };
}
