// The engines the preview can sound. Line input and the FX sequencer make no sound of their own
// offline, so they are not registered (OwnSynth renders silence for them).
import { FM_SOURCE } from "./fm.ts";
import { GRANULAR_SOURCE } from "./granular.ts";
import { OSC_SOURCE } from "./osc.ts";
import { SAMPLE_SOURCE } from "./sample.ts";
import { VADRUM_SOURCE } from "./vadrum.ts";
import { WAVETABLE_SOURCE } from "./wavetable.ts";
import type { SourceRegistry } from "./types.ts";

export const OWN_SOURCES: SourceRegistry = {
  osc: OSC_SOURCE,
  "va-drum": VADRUM_SOURCE,
  fm: FM_SOURCE,
  sample: SAMPLE_SOURCE,
  granular: GRANULAR_SOURCE,
  wavetable: WAVETABLE_SOURCE,
};
