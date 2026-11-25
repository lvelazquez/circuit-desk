// Sounds › MIDI 1 / 2: the built-in sound the track plays on the preview and from Keys, so it can be
// composed on here. When the project carries a CIRCUIT-HACKS own synth for the track, it shows below.
import { PREVIEW_PRESETS, isPreviewPresetId, type PreviewPresetId } from "@circuit-desk/patch";
import { OwnSynthView } from "./OwnSynthView.tsx";
import { SoundTabs, type SoundPage } from "./SoundTabs.tsx";
import { trackStyle } from "./tracks.ts";

export function MidiSoundView({ projectId, version, track, sound, hasOwnSynth, onSound, onPage, onPlay }: {
  projectId: string;
  version: number;
  track: 1 | 2;
  sound: PreviewPresetId;
  hasOwnSynth: boolean;
  onSound: (id: PreviewPresetId) => void;
  onPage: (p: SoundPage) => void;
  onPlay: () => void;
}) {
  const name = track === 1 ? "MIDI 1" : "MIDI 2";
  return (
    <section aria-label={`${name} sound`} className="patch-view" style={trackStyle(name)}>
      <div className="row patch-head">
        <SoundTabs page={track === 1 ? "midi1" : "midi2"} onPage={onPage} />
        <label>Preview sound
          <select id="midi-sound" value={sound} onChange={(e) => { if (isPreviewPresetId(e.target.value)) onSound(e.target.value); }}
            data-tip={`The built-in synth ${name} plays here: Play, Keys and the preview WAV. Remembered by the app for every project; not saved in the project.`}>
            {PREVIEW_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <button type="button" className="btn" onClick={onPlay} data-tip="Play a short C3 with this sound on the built-in preview. Turn on Keys to play it from the computer keyboard.">▶ Play C3</button>
      </div>
      <p className="hint">
        Heard on the built-in preview only. Playing to a MIDI output sends {name}’s notes to your gear as before.
        {hasOwnSynth && " This project also saves a CIRCUIT-HACKS own synth for this track (below). It is not emulated, so the sound above stands in for it."}
      </p>
      {hasOwnSynth && <OwnSynthView projectId={projectId} version={version} track={track} />}
    </section>
  );
}
