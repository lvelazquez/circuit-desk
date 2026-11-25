// Messages between OwnInstrument (main thread) and its AudioWorklet processor. Times are
// audio-context seconds; the worklet turns them into frames.
import type { OwnSynthSetup } from "./types.ts";

export const OWN_PROCESSOR = "circuit-desk-own-synth";

export type OwnMessage =
  | { type: "setup"; setup: OwnSynthSetup }
  | { type: "on"; time: number; note: number; velocity: number; sample?: number }
  | { type: "off"; time: number; note: number }
  | { type: "code"; time: number; code: number; value: number }
  | { type: "drum"; time: number; drum: number }
  | { type: "silence"; time: number };

export interface OwnInit { setup?: OwnSynthSetup }
