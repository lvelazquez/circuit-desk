// Sounds › MIDI 1 / 2: what the track plays on the preview and from Keys, so it can be composed on
// here. Official firmware: a built-in preset or one of the pack's synth patches. CIRCUIT-HACKS: the project's own synth (shown below,
// read-only) or one of its example patches, on the own-synth emulation; an example can be written
// into the project, or the saved synth removed from it.
import { PREVIEW_PRESETS } from "@circuit-desk/patch";
import { HACKS_PATCHES } from "@circuit-desk/patch/hacks";
import { DEFAULT_HACKS_PATCHES, DEFAULT_MIDI_SOUNDS, PROJECT_CHOICE, isMidiSoundId, packSoundId, parsePackSound, type HacksChoice, type MidiSetting, type MidiSoundId } from "./midiSounds.ts";
import { OwnSynthView } from "./OwnSynthView.tsx";
import { SoundTabs, type SoundPage } from "./SoundTabs.tsx";
import { trackStyle } from "./tracks.ts";
import { useServiceData } from "./ui/useServiceData.ts";

/** The example patches by engine, in the library's order. */
const groupsOf = (list: typeof HACKS_PATCHES) => [...new Set(list.map((p) => p.engineName))].map((engine) => ({ engine, patches: list.filter((p) => p.engineName === engine) }));
const ALL_GROUPS = groupsOf(HACKS_PATCHES);
/** Release builds have no 8-operator FM. */
const RELEASE_GROUPS = groupsOf(HACKS_PATCHES.filter((p) => p.engine !== "fm"));

export function MidiSoundView({ projectId, version, track, midi, ownEngine, onSound, onHacksSound, onWrite, onRemove, onPage, onPlay }: {
  projectId: string;
  version: number;
  track: 1 | 2;
  midi: MidiSetting;
  /** The engine of the own synth the project saves for this track, or null when it saves none. */
  ownEngine: string | null;
  onSound: (id: MidiSoundId) => void;
  onHacksSound: (id: HacksChoice) => void;
  /** Writes an example patch into the project as this track's own synth (an undoable edit). */
  onWrite: (patchId: string) => void;
  /** Removes the track's own synth from the project (an undoable edit). */
  onRemove: () => void;
  onPage: (p: SoundPage) => void;
  onPlay: () => void;
}) {
  const name = track === 1 ? "MIDI 1" : "MIDI 2";
  const chosen = midi.hacks[track - 1]!;
  const sound = midi.sounds[track - 1]!;
  const { data: pack } = useServiceData(midi.circuitHacks ? null : "packPatches", [projectId], [projectId, version]);
  const banks = pack?.banks ?? [];
  // A pack choice made in another project (or not loaded yet) still needs its option, or the picker would show another.
  const listed = !parsePackSound(sound) || banks.some((b) => b.patches.some((p) => packSoundId(b.bank, p.record) === sound));
  const fallback = PREVIEW_PRESETS.find((p) => p.id === DEFAULT_MIDI_SOUNDS[track - 1])!.name;
  // "project" with nothing saved plays the default example patch: show that one.
  const groups = midi.releaseBuild ? RELEASE_GROUPS : ALL_GROUPS;
  const offered = chosen === PROJECT_CHOICE ? !!ownEngine : groups.some((g) => g.patches.some((p) => p.id === chosen));
  const hacksValue = offered ? chosen : DEFAULT_HACKS_PATCHES[track - 1]!;
  // Both buttons can disable or leave once used: focus goes to the picker first, not to nowhere.
  const keepingFocus = (act: () => void): void => { document.getElementById("midi-sound")?.focus(); act(); };
  return (
    <section aria-label={`${name} sound`} className="patch-view" style={trackStyle(name)}>
      <div className="row patch-head">
        <SoundTabs page={track === 1 ? "midi1" : "midi2"} onPage={onPage} />
        {midi.circuitHacks ? (
          <label>Own synth
            <select id="midi-sound" value={hacksValue} onChange={(e) => onHacksSound(e.target.value)}
              data-tip={`What ${name} plays on the CIRCUIT-HACKS own-synth emulation: Play, Keys and the preview WAV. Remembered by the app; the project changes only with Write to project.`}>
              {ownEngine && <option value={PROJECT_CHOICE}>Project's own synth ({ownEngine})</option>}
              {groups.map((g) => (
                <optgroup key={g.engine} label={`CIRCUIT-HACKS examples · ${g.engine}`}>
                  {g.patches.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
        ) : (
          <label>Preview sound
            <select id="midi-sound" value={sound} onChange={(e) => { if (isMidiSoundId(e.target.value)) onSound(e.target.value); }}
              data-tip={`The sound ${name} plays on the built-in synth here: Play, Keys and the preview WAV. Remembered by the app for every project (a pack patch by its place in the pack); not saved in the project.`}>
              {!listed && <option value={sound}>{pack ? `Not in this pack: plays ${fallback}` : "Pack patch (loading)"}</option>}
              <optgroup label="Built-in presets">
                {PREVIEW_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </optgroup>
              {banks.map((b) => (
                <optgroup key={b.bank} label={`This pack · bank ${b.bank + 1}`}>
                  {b.patches.map((p) => <option key={p.record} value={packSoundId(b.bank, p.record)}>{`${p.record + 1}. ${p.name || "unnamed"}`}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
        )}
        {midi.circuitHacks && (
          <button type="button" className="btn" disabled={hacksValue === PROJECT_CHOICE} onClick={() => keepingFocus(() => onWrite(hacksValue))}
            data-tip={`Save this patch in the project as ${name}'s own synth, so CIRCUIT-HACKS plays it when it loads the project. You can undo it; Save writes a copy. Not yet checked on a device.`}>
            Write to project
          </button>
        )}
        {midi.circuitHacks && ownEngine && (
          <button type="button" className="btn" onClick={() => keepingFocus(onRemove)}
            data-tip={`Take ${name}'s own synth out of the project. The device then keeps whatever sound ${name} had before it loaded the project. You can undo it.`}>
            Remove from project
          </button>
        )}
        <button type="button" className="btn" onClick={onPlay} data-tip="Play a short C3 with this sound on the built-in preview. Turn on Keys to play it from the computer keyboard.">▶ Play C3</button>
      </div>
      <p className="hint">
        {midi.circuitHacks
          ? `An emulation of CIRCUIT-HACKS’ own synth, not checked against a device. On the device ${name} plays what the project saves: a sound picked here changes that only with Write to project.`
          : `Heard on the built-in preview only. Playing to a MIDI output sends ${name}’s notes to your gear as before.${ownEngine ? " This project also saves a CIRCUIT-HACKS own synth for this track (below): choose the CIRCUIT-HACKS firmware to hear it." : ""}`}
      </p>
      {ownEngine && <OwnSynthView projectId={projectId} version={version} track={track} />}
    </section>
  );
}
