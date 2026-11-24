// The Editor view: track and pattern pickers, the editing tool and snap, the piano roll with its lanes,
// then the drum lanes and the drum automation lanes.
import { useState, type KeyboardEvent } from "react";
import type { DrumStepIn, DrumTrackName, NoteStepIn, StepEdit, TrackName } from "@circuit-desk/core-service";
import type { DrumPatternData, PatternData } from "./desk.ts";
import { DrumLanes, type Tool } from "./DrumLanes.tsx";
import { DrumAutomation, type LaneEdit } from "./EditorView.tsx";
import { PianoRoll } from "./PianoRoll.tsx";
import { NOTE_TRACKS } from "./tracks.ts";

export interface EditorPaneProps {
  projectId: string | null;
  version: number;
  /** Follow playback: the piano roll keeps the playhead and the playing notes in view. */
  follow: boolean;
  track: TrackName;
  pattern: number;
  data: PatternData;
  drums: readonly DrumPatternData[];
  drumSel: { drum: DrumTrackName; step: number } | null;
  onTrack: (t: TrackName) => void;
  onPattern: (n: number) => void;
  onSelectStep: (s: number | null) => void;
  onSelectDrum: (d: DrumTrackName, s: number) => void;
  onNoteSteps: (steps: NoteStepIn[], label: string) => void;
  onDrumSteps: (drum: DrumTrackName, steps: DrumStepIn[], label: string) => void;
  /** A group edit across tracks or drums, one undoable change. */
  onEdits: (edits: StepEdit[], label: string) => void;
  /** A short message for the status line (a move that was refused, a hit that was replaced). */
  onNotice: (text: string) => void;
  onLaneEdit: LaneEdit;
}

export function EditorPane(p: EditorPaneProps) {
  const [tool, setTool] = useState<Tool>("select");
  const [snap, setSnap] = useState<number>(6);
  // B switches between the select and draw tools anywhere in the Editor except while typing in a field.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key.toLowerCase() !== "b" || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) return;
    e.preventDefault(); setTool((t) => (t === "select" ? "draw" : "select"));
  };
  return (
    <div className="editor-pane" onKeyDown={onKeyDown}>
      <div className="row">
        <label>Track
          <select data-tip="The note track shown in the piano roll." value={p.track} onChange={(e) => p.onTrack(e.target.value as TrackName)}>
            {NOTE_TRACKS.map((t) => <option key={t}>{t}</option>)}
          </select>
        </label>
        <label>Pattern
          <select data-tip="The pattern shown in the piano roll and the drum grid." value={p.pattern} onChange={(e) => p.onPattern(Number(e.target.value))}>
            {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <div role="group" aria-label="Editing tool" className="row">
          <button type="button" className="btn" aria-pressed={tool === "select"} data-tip="Select tool: click or drag a box to select, drag to move. Press B to switch tools." onClick={() => setTool("select")}>Select</button>
          <button type="button" className="btn" aria-pressed={tool === "draw"} data-tip="Draw tool: drag to paint notes or hits; drag over existing ones to erase them. Press B to switch tools." onClick={() => setTool("draw")}>Draw</button>
        </div>
        <label>Snap
          <select data-tip="How far a drag moves things: a whole step, or one sixth of a step. Holding Cmd while dragging snaps to a sixth." value={snap} onChange={(e) => setSnap(Number(e.target.value))}>
            <option value={6}>Step</option>
            <option value={1}>Sixth</option>
          </select>
        </label>
      </div>
      {p.data.kind === "notes" ? <PianoRoll projectId={p.projectId} version={p.version} follow={p.follow} track={p.track} pattern={p.pattern} data={p.data} tool={tool} snap={snap} onNoteSteps={p.onNoteSteps} onLaneEdit={p.onLaneEdit} onSelectStep={p.onSelectStep} onNotice={p.onNotice} />
        : <p className="hint">Choose a Synth or MIDI track for the piano roll.</p>}
      <h2 className="visually-hidden">Drums</h2>
      <div className="stack-gap-xl">
        <DrumLanes pattern={p.pattern} drums={p.drums} selected={p.drumSel} tool={tool} snap={snap} onSelect={p.onSelectDrum} onDrumSteps={p.onDrumSteps} onEdits={p.onEdits} onNotice={p.onNotice} />
        <DrumAutomation projectId={p.projectId} version={p.version} pattern={p.pattern} onLaneEdit={p.onLaneEdit} />
      </div>
    </div>
  );
}
