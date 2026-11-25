// Built-in sounds for MIDI 1 / 2 on the preview, so those tracks can be composed on without external
// gear. Each is the guide's default patch with a few values changed (no pack or Novation preset data),
// played by the same Nova voice as Synth 1 / 2. They are never written to a project.
import { editPatchBytes, initPatchBytes } from "./patch.ts";

export interface PreviewPreset {
  id: string;
  /** At most 16 ASCII characters: it is also the patch name. */
  name: string;
  /** Parameter ids (format.ts) that differ from the default patch. */
  values: Readonly<Record<string, number>>;
}

// Waves: 1 triangle, 2 sawtooth, 13 square. Polyphony: 0 mono (the default is poly).
export const PREVIEW_PRESETS = [
  {
    id: "keys", name: "Soft Keys",
    values: {
      "osc1.wave": 1, "osc2.wave": 13, "osc2.semitones": 76, "mixer.osc2": 30,
      "filter.frequency": 92, "env1.attack": 2, "env1.decay": 88, "env1.sustain": 60, "env1.release": 50,
    },
  },
  {
    id: "bass", name: "Round Bass",
    values: {
      "voice.polyphony": 0, "osc1.wave": 2, "osc2.wave": 13, "osc2.semitones": 52, "mixer.osc1": 100, "mixer.osc2": 100,
      "filter.frequency": 48, "filter.resonance": 30, "filter.env2ToFrequency": 90,
      "env1.attack": 0, "env1.decay": 80, "env1.sustain": 100, "env1.release": 25, "env2.decay": 60, "env2.sustain": 10,
    },
  },
  {
    id: "lead", name: "Bright Lead",
    values: {
      "voice.polyphony": 0, "voice.portamento": 20, "osc1.wave": 2, "osc2.wave": 2, "osc2.cents": 74, "mixer.osc1": 100, "mixer.osc2": 90,
      "filter.frequency": 96, "filter.resonance": 20, "env1.attack": 4, "env1.sustain": 110, "env1.release": 35,
    },
  },
  {
    id: "pad", name: "Warm Pad",
    values: {
      "osc1.wave": 2, "osc2.wave": 2, "osc1.cents": 56, "osc2.cents": 72, "mixer.osc1": 90, "mixer.osc2": 90,
      "filter.frequency": 70, "env1.attack": 60, "env1.decay": 90, "env1.sustain": 110, "env1.release": 70, "fx.chorusLevel": 70,
    },
  },
  {
    id: "pluck", name: "Pluck",
    values: {
      "osc1.wave": 13, "osc2.wave": 2, "mixer.osc2": 60, "filter.frequency": 45, "filter.resonance": 35, "filter.env2ToFrequency": 105,
      "env1.attack": 0, "env1.decay": 62, "env1.sustain": 0, "env1.release": 45, "env2.attack": 0, "env2.decay": 48, "env2.sustain": 0,
    },
  },
] as const satisfies readonly PreviewPreset[];

export type PreviewPresetId = (typeof PREVIEW_PRESETS)[number]["id"];

export const isPreviewPresetId = (v: unknown): v is PreviewPresetId => PREVIEW_PRESETS.some((p) => p.id === v);

/** The preset as a 340 B patch. */
export function presetPatchBytes(id: PreviewPresetId): Uint8Array {
  const preset = PREVIEW_PRESETS.find((p) => p.id === id)!;
  return editPatchBytes(initPatchBytes(), preset.values, preset.name);
}
