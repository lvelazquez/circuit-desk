// CIRCUIT-HACKS' example own-synth patches as MIDI 1 / 2 preview sounds when that firmware is chosen.
// Its own import path ("@circuit-desk/patch/hacks"), not the package index: it decodes base64 as it
// loads, which an AudioWorklet (no atob) cannot, and one failed import takes the whole worklet down.
import { HACKS_PATCH_DATA } from "./hacks-patches.ts";
import { FM8_REC_LEN, OWN_ENGINE_NAMES, OWN_PAD_LEN, parseFm8Record, parseOwnPatch, type OwnEngine } from "./ownsynth.ts";

export interface HacksPatch {
  id: string;
  name: string;
  engine: OwnEngine;
  engineName: string;
  /** The 172-byte record. */
  pad: Uint8Array;
  /** The 224-byte 8-operator FM record, when the file carries a valid one. */
  fm8: Uint8Array | null;
}

const decode = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

export const HACKS_PATCHES: readonly HacksPatch[] = HACKS_PATCH_DATA.map(([id, name, b64]) => {
  const bytes = decode(b64);
  const pad = bytes.slice(0, OWN_PAD_LEN);
  const rec = bytes.slice(OWN_PAD_LEN, OWN_PAD_LEN + FM8_REC_LEN);
  const engine = parseOwnPatch(pad)!.engine;
  return { id, name, engine, engineName: OWN_ENGINE_NAMES[engine], pad, fm8: parseFm8Record(rec) ? rec : null };
});

export const hacksPatch = (id: string): HacksPatch | null => HACKS_PATCHES.find((p) => p.id === id) ?? null;
