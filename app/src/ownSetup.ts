// Builds what the own synth needs to sound a MIDI track: the record and, for the engines that read
// them, the pack's samples or Components' wavetables.
import type { OwnAssets, OwnSample, OwnSynthSetup } from "@circuit-desk/engine";
import { parseOwnPatch } from "@circuit-desk/patch";
import { novaTables, packLoader } from "./audio.ts";
import { call } from "./desk.ts";
import { ownChoice, type MidiSetting, type OwnChoice } from "./midiSounds.ts";

/** What each MIDI track plays under CIRCUIT-HACKS (MIDI 1, MIDI 2). */
export async function ownChoices(projectId: string, midi: MidiSetting): Promise<[OwnChoice, OwnChoice]> {
  const records = await call("ownSynthRecords", projectId);
  return [ownChoice(0, midi.hacks[0], records[0] ?? null, midi.releaseBuild), ownChoice(1, midi.hacks[1], records[1] ?? null, midi.releaseBuild)];
}

const samples = new Map<string, Promise<ReadonlyMap<number, OwnSample>>>();

/** All the pack's samples, decoded once per project. A pack without samples gives an empty map. */
function packSamples(projectId: string): Promise<ReadonlyMap<number, OwnSample>> {
  let p = samples.get(projectId);
  if (!p) {
    const load = packLoader(projectId);
    p = call("packSamples", projectId).then(async (pack) => {
      const out = new Map<number, OwnSample>();
      await Promise.all(pack.samples.map(async ({ index }) => {
        const b = await load(index);
        if (b) out.set(index, { sampleRate: b.sampleRate, channels: Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c).slice()) });
      }));
      return out;
    });
    samples.set(projectId, p);
  }
  return p;
}

/** Components' frames by wave number (14..29), nine cycles each, when they were saved. */
async function wavetables(): Promise<ReadonlyMap<number, readonly Float32Array[]> | undefined> {
  const t = await novaTables();
  if (!t) return undefined;
  return new Map(Array.from({ length: 16 }, (_, w) => [14 + w, Array.from({ length: 9 }, (_, f) => {
    const at = (w * 9 + f) * 128;
    return Float32Array.from(t.wavetables.subarray(at, at + 128), (v) => (v - 128) / 128);
  })]));
}

export async function ownSetup(projectId: string, choice: OwnChoice, bpm: number): Promise<OwnSynthSetup> {
  const engine = parseOwnPatch(choice.pad)?.engine;
  const assets: OwnAssets = {};
  if (engine === "sample" || engine === "granular" || engine === "wavetable") assets.samples = await packSamples(projectId);
  if (engine === "wavetable") { const w = await wavetables(); if (w) assets.wavetables = w; }
  return { pad: choice.pad, fm8: choice.fm8, bpm, assets };
}
