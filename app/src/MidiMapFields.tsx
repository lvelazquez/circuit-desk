// The custom per-track MIDI map, in Playback ▾: a channel (1–16) for each track and a note for
// each drum track. Each change is kept at once (an app preference, not part of the project).
import { CIRCUIT_MAP, sameMap, withChannel, withDrumNote, type MidiMap } from "./midiMap.ts";
import { NumberField } from "./NumberField.tsx";
import { DRUM_NAMES, TRACK_NAMES } from "./tracks.ts";

const CHANNELS = Array.from({ length: 16 }, (_, i) => i + 1);

export function MidiMapFields({ map, onChange }: { map: MidiMap; onChange: (m: MidiMap) => void }) {
  const circuit = sameMap(map, CIRCUIT_MAP);
  return (
    <fieldset className="midi-map">
      <legend>Per-track channels</legend>
      <div className="midi-map-grid">
        {TRACK_NAMES.map((t, i) => (
          <label key={t}>{t}
            <select id={`midi-channel-${i + 1}`} value={map.channels[i]} onChange={(e) => onChange(withChannel(map, i, Number(e.target.value)))}
              data-tip={`The MIDI channel ${t} plays on through a MIDI port, and is written on in MIDI and Live exports. The Circuit's: ${CIRCUIT_MAP.channels[i]}.`}>
              {CHANNELS.map((c) => <option key={c} value={c}>Ch {c}</option>)}
            </select>
          </label>
        ))}
      </div>
      <div className="midi-map-grid">
        {DRUM_NAMES.map((d, i) => (
          <NumberField key={d} label={`${d} note`} value={map.drumNotes[i] ?? 60} min={0} max={127} onCommit={(v) => onChange(withDrumNote(map, i, v))}
            tip={`The note ${d} plays (0–127, 60 = C4). The Circuit's: ${CIRCUIT_MAP.drumNotes[i]}. Enter keeps it, Escape undoes the typing.`} />
        ))}
      </div>
      <button type="button" className="btn" disabled={circuit} onClick={() => onChange({ channels: [...CIRCUIT_MAP.channels], drumNotes: [...CIRCUIT_MAP.drumNotes] })}
        data-tip="Set every channel and drum note back to the Circuit's: Synth 1–2 on 1–2, MIDI 1–2 on 3–4, drums on 10 at 60, 62, 64, 65.">Reset to the Circuit's</button>
    </fieldset>
  );
}
