// The window's top bar, one row: the project, the transport with Follow and its Playback settings,
// Keys, Undo/Redo, the Live link and Export. The views are tabs of the pane beside the Circuit
// panel. The Projects icon and the project's name (double-click to rename) lead the row; Save sits
// with Undo/Redo. Opening and saving are also in the File menu (⌘O, ⌘S, ⌥⌘S) and on the panel.
import { bridge, type Scenes, type Summary } from "./desk.ts";
import type { Firmware } from "./hooks.ts";
import { InlineName } from "./ui/InlineName.tsx";
import { Popover } from "./ui/Popover.tsx";
import { MidiMapFields } from "./MidiMapFields.tsx";
import type { KeySound } from "./useKeyboardPlayer.ts";
import type { Recorder } from "./useRecorder.ts";
import { LIVE_SHORT, type LiveLinkControl } from "./useLiveLink.ts";
import { parsePlayFrom, playFromValue, type Player, type PlayTarget } from "./usePlayer.ts";

export interface ToolbarProps {
  summary: Summary | null;
  projectId: string | null;
  scenes: Scenes | null;
  player: Player;
  recorder: Recorder;
  keys: { on: boolean; setOn: (on: boolean) => void };
  keySound: KeySound | null;
  firmware: Firmware | null;
  onFirmware: (id: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onExport: (kind: "midi" | "als" | "audio" | "syx") => void;
  /** Opens File › Write to Card…. */
  onWriteCard: () => void;
  /** Which synth Export › Synth patch writes. */
  patchSynth: 1 | 2;
  /** Follow playback: the views show the pattern and steps that are playing. */
  follow: boolean;
  onFollow: (on: boolean) => void;
  live: LiveLinkControl;
  libraryOpen: boolean;
  onLibrary: () => void;
  onSave: () => void;
  onRename: (name: string) => void;
}

/** The Live link toggle with its state, and an announcement of each change for screen readers. */
function LiveLink({ live, projectId }: { live: LiveLinkControl; projectId: string | null }) {
  const state = live.status?.state ?? "off";
  const short = LIVE_SHORT[state];
  const notes = live.status?.notes.length ? ` Left out: ${live.status.notes.join("; ")}.` : "";
  const last = live.status?.lastPush ? ` Last push: ${live.status.lastPush.clips} clip${live.status.lastPush.clips === 1 ? "" : "s"} at ${new Date(live.status.lastPush.at).toLocaleTimeString()}.` : "";
  return (
    <div role="group" aria-label="Live link" className="row">
      <button type="button" className="btn live-link" aria-pressed={live.on} disabled={live.busy || (!projectId && !live.on)} aria-keyshortcuts="Shift+Meta+L"
        data-state={live.on || state !== "off" ? state : "off"}
        data-tip={`Live link (⇧⌘L): pushes this project's clips into the running Live set through the Producer Pal device (one Live track per Circuit track, a row per scene and per pattern), then each edit's changed clips about a second later. ${live.status?.message ?? ""}${last}${notes}`}
        onClick={() => void live.toggle()}>
        <span className="live-dot" aria-hidden="true" />Live{live.on || (state !== "off" && state !== "connected") ? <>{" "}<span className="live-state">{short}</span></> : null}
      </button>
      <span aria-live="polite" className="visually-hidden">{live.on ? `Live link: ${short}` : ""}</span>
    </div>
  );
}

export function Toolbar(p: ToolbarProps) {
  const { summary, player, firmware, recorder } = p;
  const edits = summary?.edits ? `${summary.edits} edit${summary.edits > 1 ? "s" : ""}, ` : "";
  const meta = summary ? ` · ${summary.tempo.value} BPM${summary.unsaved ? ` · ${edits}unsaved` : ""}` : "";
  return (
    <header className="toolbar" id="toolbar">
      <a className="skip-link" href="#workspace" onClick={(e) => { e.preventDefault(); document.getElementById("workspace")?.focus(); }}>Skip to workspace</a>
      <h1 className="visually-hidden">Circuit Desk</h1>
      <button type="button" className="btn btn-icon" aria-label="Projects" aria-pressed={p.libraryOpen}
        data-tip={p.libraryOpen ? "Hide the project library." : "Show the project library, where you left it."} onClick={p.onLibrary}>
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5" /><path d="M6 2.5v11M3 5.5h1.5M3 8h1.5M3 10.5h1.5" /></svg>
      </button>
      <span className="project-name">
        {summary
          ? <><InlineName value={summary.name} label="Project name" tip={`Double-click (or press Enter) to rename. ${summary.path}`} onCommit={p.onRename} /><span>{meta}</span></>
          : <span data-tip="Open a project from the library or File › Open Project… (⌘O).">No project</span>}
      </span>

      <div role="group" aria-label="Transport" className="row">
        <button type="button" className="btn" aria-pressed={player.playing} disabled={!p.projectId} aria-keyshortcuts="Space Meta+Enter"
          data-tip="Play or stop (Space, or ⌘↩ from anywhere). Plays what the menu beside it says. Edits made while playing are heard at once."
          onClick={() => (player.playing ? player.stop() : void player.play())}>{player.playing ? "■ Stop" : "▶ Play"}</button>
        <button type="button" className="btn" aria-pressed={p.follow} aria-keyshortcuts="Meta+L"
          data-tip="Follow playback (⌘L): while playing, the piano roll, drum grid and pads show the pattern the current track is playing, and keep its playhead and notes in view. Off: they stay where you put them."
          onClick={() => p.onFollow(!p.follow)}>Follow</button>
        <label className="visually-hidden" htmlFor="play-from">What plays</label>
        <select id="play-from" value={playFromValue(player.playFrom)} disabled={!p.projectId} onChange={(e) => player.choosePlayFrom(parsePlayFrom(e.target.value))}
          data-tip="What Play plays: the current pattern chains, the scene chain, one scene, or one pattern on every track. Changing it while playing starts the new part from its beginning.">
          <option value="current">Current patterns</option>
          <option value="scenes">Scene chain</option>
          <optgroup label="One scene">
            {Array.from({ length: 16 }, (_, i) => <option key={i} value={`scene:${i + 1}`}>Scene {i + 1}{p.scenes?.scenes[i]?.saved ? " •" : ""}</option>)}
          </optgroup>
          <optgroup label="One pattern, all tracks">
            {Array.from({ length: 8 }, (_, i) => <option key={i} value={`pattern:${i + 1}`}>Pattern {i + 1}</option>)}
          </optgroup>
        </select>
        <Popover label="Playback ▾" tip="Where playback goes and how: the output, MIDI channels, clock, the preview's effects, and your Circuit's firmware.">
          {() => (
            <>
              <label>Output
                <select id="midi-out" value={player.portId ?? ""} onChange={(e) => player.choosePort(e.target.value)}
                  data-tip="Built-in preview: the app's own sound (pack drums, Synth 1/2 patches, approximate effects). A MIDI port: your Circuit (load the same project on it) or Live through the IAC bus.">
                  <option value="">{player.ports.length ? "Choose an output…" : "No MIDI outputs"}</option>
                  {player.ports.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                </select>
              </label>
              <label>Record from
                <select id="midi-in" value={recorder.inputId} onChange={(e) => recorder.chooseInput(e.target.value)} disabled={recorder.armed}
                  data-tip="The MIDI input Record listens to (the computer keyboard's Keys are always heard too). Notes on any channel go to the current track; knobs on the CCs the Circuit uses for its automation lanes are recorded too.">
                  <option value="">{recorder.inputs.length ? "Keys only" : "No MIDI inputs: Keys only"}</option>
                  {recorder.inputs.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                </select>
              </label>
              <label>Recording
                <select id="record-mode" value={recorder.mode} onChange={(e) => recorder.setMode(e.target.value === "replace" ? "replace" : "overdub")} disabled={recorder.armed}
                  data-tip="Overdub adds what you play to the pattern. Replace first empties the steps the take passes over.">
                  <option value="overdub">Overdub (add)</option>
                  <option value="replace">Replace</option>
                </select>
              </label>
              <button type="button" className="btn" id="record" aria-pressed={recorder.armed} disabled={!p.projectId} aria-keyshortcuts="F9 Alt+Meta+R"
                data-tip="Record into the pattern the current track is playing (F9, or ⌥⌘R), on Synth 1/2 and MIDI 1/2. Starts playback if stopped; turning it off or stopping writes the take as one undoable edit, quantised to sixths of a step."
                onClick={() => recorder.setRecord(!recorder.armed)}>● Record</button>
              <button type="button" className="btn" id="capture-pattern" disabled={!p.projectId || recorder.armed} aria-keyshortcuts="Shift+Meta+C"
                data-tip="Capture (⇧⌘C): what you just played on the MIDI input or Keys, without recording, becomes the current track's next empty pattern: the last phrase, up to 2 bars, as 16 or 32 steps. One undoable edit."
                onClick={() => void recorder.capture()}>Capture</button>
              <label>Channels and notes
                <select id="play-target" value={player.target} onChange={(e) => player.chooseTarget(e.target.value as PlayTarget)}
                  data-tip="Which channels and notes playback uses on a MIDI port, and the MIDI and Live exports. For the Circuit: the device's defaults (Synth 1–2 on 1–2, MIDI 1–2 on 3–4, drums on 10). Custom: your own per track, kept between launches. Live set: playback only, the exported play-along set's (drums on 10–13, kit keys).">
                  <option value="circuit">For the Circuit</option>
                  <option value="custom">Custom</option>
                  <option value="live">For the Live play-along set</option>
                </select>
              </label>
              {player.target === "custom" && <MidiMapFields map={player.midiMap} onChange={player.setMidiMap} />}
              <label className="check" data-tip="Also send MIDI clock with start and stop, so the device or Live follows the app's tempo. Set before pressing Play.">
                <input type="checkbox" checked={player.clock} disabled={player.playing} onChange={(e) => player.setClock(e.target.checked)} /> Send MIDI clock
              </label>
              <button type="button" className="btn" aria-pressed={player.fx} disabled={player.portId !== "preview"}
                data-tip="Built-in preview only. On: track levels and pans, sidechains, drum knobs, patch distortion, EQ and chorus, reverb and delay. Off: every track dry, to compare. Reverb, delay, chorus and distortion are approximations."
                onClick={() => player.setFx(!player.fx)}>Preview FX {player.fx ? "on" : "off"}</button>
              <label>Your Circuit's firmware
                <select id="firmware" value={firmware?.current.id ?? ""} disabled={!firmware} onChange={(e) => p.onFirmware(e.target.value)}
                  data-tip={firmware ? `${firmware.current.name} ${firmware.current.versions}. ${firmware.current.description} It decides what the MIDI tracks and CIRCUIT-HACKS data mean.` : "The firmware on your Circuit Tracks."}>
                  {firmware?.available.map((f) => <option key={f.id} value={f.id}>{f.short}</option>)}
                </select>
              </label>
              <button type="button" className="btn" id="switch-firmware" onClick={() => void bridge().switchFirmware()}
                data-tip="Install CIRCUIT-HACKS or go back to the official firmware on your Circuit, with CIRCUIT-HACKS' own installer in a separate window (File › Switch Firmware…). The menu above only tells the app which one you run.">Switch Firmware…</button>
            </>
          )}
        </Popover>
        <button type="button" className="btn" aria-pressed={p.keys.on} disabled={!p.keySound} aria-keyshortcuts="M Meta+K"
          data-tip="Play the current synth's patch (or the chosen pack patch) from the computer keyboard (M, or ⌘K): A to ; are notes, W E T Y U O P sharps, Z/X octave, C/V velocity, Esc turns it off. Playing keys never edits the project."
          onClick={() => p.keys.setOn(!p.keys.on)}>⌨ Keys</button>
      </div>

      <div role="group" aria-label="History" className="row">
        <button type="button" className="btn" disabled={!summary?.unsaved} onClick={p.onSave} aria-keyshortcuts="Meta+S"
          data-tip="Save the project, all its patterns (⌘S). A file outside Copies is never changed: the first save makes a copy, later saves overwrite it. File › Save a Copy (⌥⌘S) keeps a separate snapshot.">Save</button>
        <button type="button" className="btn" disabled={!summary?.edits} onClick={p.onUndo} aria-keyshortcuts="Meta+Z" data-tip="Undo the last edit to this project (⌘Z). Edits from the app and from Claude over MCP share one history.">Undo</button>
        <button type="button" className="btn" disabled={!summary?.canRedo} onClick={p.onRedo} aria-keyshortcuts="Shift+Meta+Z" data-tip="Redo the last undone edit (⇧⌘Z).">Redo</button>
      </div>

      <LiveLink live={p.live} projectId={p.projectId} />

      <Popover label="Export ▾" align="end" tip="Export the project to ~/Circuit Desk/Exports: a MIDI file, a Live set, the preview as audio, or a synth patch; or push its clips into the running Live set.">
        {(close) => (
          <>
            <button type="button" className="btn menu-item" disabled={!p.projectId || p.live.busy} aria-keyshortcuts="Alt+Meta+L"
              data-tip="Push every Session clip of this project into the running Live set once, through the Producer Pal device (⌥⌘L). On the tracks named after the Circuit's (created when missing), the clips in the project's rows are replaced and the rows are named. Works with the Live link off."
              onClick={() => { close(); void p.live.push(); }}>Push to Live</button>
            {([
              ["midi", "MIDI file", "A multitrack MIDI file of the arrangement, with automation as CC (⌘E)."],
              ["als", "Live set", "An Ableton Live 12 set: patterns as Session clips, scenes as scenes, the arrangement as clips; plus a play-along set that listens to the app over the IAC bus (⇧⌘E)."],
              ["audio", "Preview audio (WAV)", "The arrangement as heard on the built-in preview, as a WAV file (⌥⌘E)."],
              ["syx", `Synth ${p.patchSynth} patch (.syx)`, `Synth ${p.patchSynth}'s patch as a .syx file, Novation's portable patch format. Nothing is sent to a device (⌥⌘P).`],
            ] as const).map(([kind, label, tip]) => (
              <button key={kind} type="button" className="btn menu-item" disabled={!p.projectId} data-tip={tip} onClick={() => { close(); p.onExport(kind); }}>{label}</button>
            ))}
            <button type="button" className="btn menu-item" disabled={!p.projectId} onClick={() => { close(); p.onWriteCard(); }}
              data-tip="Put the project's saved copy into a slot on the SD card (File › Write to Card…): review the plan, confirm, and whatever the slot held is backed up first.">Write to card…</button>
          </>
        )}
      </Popover>
    </header>
  );
}
