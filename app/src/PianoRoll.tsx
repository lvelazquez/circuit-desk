// The piano roll of a note track, edited the way a DAW's is. Mouse: click a note or drag a box to select
// (Shift or Cmd adds), drag to move the selection in time and pitch (Alt: copy), drag a note's end to change
// its length and its start to trim it, double-click to add or remove a note, the draw tool paints notes, and
// the velocity stems under the roll are dragged to set velocity. Keyboard: see the hint under the roll.
// All the editing logic is in selection.ts; every change is one setSteps call, so one undo.
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import type { NoteStepIn, TrackName } from "@circuit-desk/core-service";
import { getNoteClip, setNoteClip } from "./clipboard.ts";
import type { NotePatternData } from "./desk.ts";
import type { Tool } from "./DrumLanes.tsx";
import { AutomationLanes, type LaneEdit } from "./EditorView.tsx";
import { clamp, isBlackKey, noteName, noteSpoken, rollRange, STEPS, stepMap, toggleNote } from "./model.ts";
import { usePlayStep } from "./playheads.ts";
import * as S from "./selection.ts";
import { TRACK_NAMES, trackStyle } from "./tracks.ts";
import { DRAG_THRESHOLD, useGesture } from "./ui/useGesture.ts";

const vars = (v: Record<string, number>): CSSProperties => Object.fromEntries(Object.entries(v).map(([k, x]) => [`--${k}`, String(x)])) as CSSProperties;
const tokenPx = (el: Element, name: string): number => parseFloat(getComputedStyle(el).getPropertyValue(name)) || 1;
/** Grabbing a note this close to its end (in steps) resizes it; this close to its start (long notes only) trims it. */
const RESIZE_ZONE = 0.35, TRIM_ZONE = 0.2, TRIM_MIN_WIDTH = 0.6;
/** A velocity stem is picked within this many steps of the pointer. */
const STEM_REACH = 0.2;
const DEFAULT_GATE = 6, DEFAULT_VELOCITY = 100;

type Note = { step: number; note: number; velocity: number; gate: number; micro: number };
const posOf = (n: Note): number => S.posOf(n.step, n.micro);

type G =
  | { kind: "move" | "resize" | "trim"; copy: boolean; down: string; wasSelected: boolean; additive: boolean; cx: number; cy: number; x0: number; p0: number; dSixths: number; dPitch: number; moved: boolean }
  | { kind: "marquee"; base: S.Selection; cx: number; cy: number; x0: number; p0: number; x1: number; p1: number; moved: boolean }
  | { kind: "draw"; pos: number; note: number; x0: number; gate: number; moved: boolean }
  | { kind: "velocity"; keys: S.Selection; absolute: boolean; cy: number; y0: number; dv: number; v: number };

export function PianoRoll({ projectId, version, follow, track, pattern, data, tool, snap, onNoteSteps, onSelectStep, onLaneEdit, onNotice }: {
  projectId: string | null; version: number; follow: boolean; track: TrackName; pattern: number; data: NotePatternData;
  tool: Tool;
  /** Sixths one snap unit is: 6 = a whole step, 1 = a sixth. Holding Cmd or Ctrl while dragging snaps to a sixth. */
  snap: number;
  onNoteSteps: (steps: NoteStepIn[], label: string) => void; onSelectStep: (s: number) => void; onLaneEdit: LaneEdit;
  onNotice: (text: string) => void;
}) {
  const playStep = usePlayStep(TRACK_NAMES.indexOf(track), pattern);
  const notes = stepMap(data.steps);
  const all: Note[] = data.steps.flatMap((s) => s.notes.map((n) => ({ ...n, step: s.step })));
  const [cursor, setCursor] = useState<{ step: number; pitch: number }>(() => ({ step: 1, pitch: all[0]?.note ?? 60 }));
  const [sel, setSel] = useState<S.Selection>(S.EMPTY);
  const gesture = useGesture<G>();
  const rows = rollRange([...all.map((n) => n.note), cursor.pitch]);
  const top = rows[0] ?? 127;
  const roll = useRef<HTMLDivElement | null>(null);
  const body = useRef<HTMLDivElement | null>(null);
  const stems = useRef<HTMLDivElement | null>(null);
  // Follow: keep the playhead and the notes it plays in view. The roll jumps a page at a time (as
  // DAWs do) instead of scrolling smoothly, so following adds no motion.
  useEffect(() => {
    const el = roll.current;
    if (!follow || playStep === null || !el) return;
    const stepPx = tokenPx(el, "--size-roll-step"), keysPx = tokenPx(el, "--size-roll-keys"), rowPx = tokenPx(el, "--size-roll-row");
    const x = (playStep - 1) * stepPx;
    if (x < el.scrollLeft || x + stepPx > el.scrollLeft + el.clientWidth - keysPx) el.scrollLeft = x;
    const ys = (notes.get(playStep) ?? []).map((n) => (top - n.note) * rowPx);
    if (!ys.length) return;
    const y0 = Math.min(...ys), y1 = Math.max(...ys) + rowPx;
    if (y0 < el.scrollTop || y1 > el.scrollTop + el.clientHeight) el.scrollTop = Math.max(0, (y0 + y1 - el.clientHeight) / 2);
    // Only a new playhead position moves the view; edits while playing do not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [follow, playStep, pattern]);
  // A new track or pattern starts with nothing selected.
  useEffect(() => { setSel(S.EMPTY); }, [track, pattern]);

  const live = new Set([...sel].filter((k) => { const p = S.parseNoteKey(k); return !!p && !!notes.get(p.step)?.some((n) => n.note === p.note); }));
  const here = (notes.get(cursor.step) ?? []).find((n) => n.note === cursor.pitch);
  const { firstStep, lastStep } = data.settings;
  const unit = (e: { metaKey: boolean; ctrlKey: boolean }): number => (e.metaKey || e.ctrlKey ? 1 : snap);

  const move = (step: number, pitch: number): void => { const s = clamp(step, 1, STEPS); setCursor({ step: s, pitch: clamp(pitch, 0, 127) }); onSelectStep(s); };
  /** What a command acts on: the selection, or the note under the cursor when nothing is selected. */
  const target = (): S.Selection => (live.size ? live : here ? new Set([S.noteKey(cursor.step, cursor.pitch)]) : S.EMPTY);
  const commit = (r: S.NoteEditResult, label: string): boolean => {
    if (r.refused.length) { onNotice(`Not done: ${r.refused[0]}`); return false; }
    if (!r.steps.length) return false;
    onNoteSteps(r.steps, label);
    setSel(r.selection);
    return true;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === "Escape") { if (gesture.ref.current) gesture.set(null); else setSel(S.EMPTY); return; }
    const mod = e.metaKey || e.ctrlKey, key = e.key.toLowerCase();
    if (mod) {
      if (key === "a") { e.preventDefault(); setSel(S.allNotes(data.steps)); return; }
      if (key === "c" || key === "x") {
        const clip = S.copyNotes(data.steps, target());
        if (!clip) return;
        e.preventDefault(); setNoteClip(clip);
        if (key === "x") commit(S.deleteNotes(data.steps, target()), "cut notes"); else onNotice(`Copied ${clip.items.length} note${clip.items.length === 1 ? "" : "s"}`);
        return;
      }
      if (key === "v") {
        const clip = getNoteClip();
        if (!clip) return;
        e.preventDefault(); commit(S.pasteNotes(data.steps, clip, S.posOf(cursor.step, 0)), "pasted notes");
        return;
      }
      if (key === "d") { e.preventDefault(); if (target().size) commit(S.duplicateNotes(data.steps, target()), "duplicated notes"); return; }
      if (key === "u") { e.preventDefault(); if (target().size) commit(S.quantizeNotes(data.steps, target()), "quantized notes"); return; }
      return;
    }
    const big = e.shiftKey ? 12 : 1;
    if (e.altKey && e.key.startsWith("Arrow") && target().size) {
      // Alt + arrows move the selection (or the note under the cursor): a step sideways, a semitone (Shift: an octave) up or down.
      e.preventDefault();
      const dx = e.key === "ArrowLeft" ? -S.SIXTHS : e.key === "ArrowRight" ? S.SIXTHS : 0, dy = e.key === "ArrowUp" ? big : e.key === "ArrowDown" ? -big : 0;
      if (commit(S.moveNotes(data.steps, target(), dx, dy), `moved ${target().size > 1 ? "notes" : noteName(cursor.pitch)}`)) move(cursor.step + dx / S.SIXTHS, cursor.pitch + dy);
      return;
    }
    switch (e.key) {
      case "ArrowLeft": case "ArrowRight": case "ArrowUp": case "ArrowDown": {
        e.preventDefault();
        const step = clamp(cursor.step + (e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0), 1, STEPS), pitch = clamp(cursor.pitch + (e.key === "ArrowUp" ? big : e.key === "ArrowDown" ? -big : 0), 0, 127);
        move(step, pitch);
        const k = S.noteKey(step, pitch), has = !!notes.get(step)?.some((n) => n.note === pitch);
        // Shift+Left/Right extend the selection over the notes the cursor lands on; a plain move selects the note under it.
        if (e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) setSel(new Set([...live, ...(here ? [S.noteKey(cursor.step, cursor.pitch)] : []), ...(has ? [k] : [])]));
        else setSel(has ? new Set([k]) : S.EMPTY);
        return;
      }
      case "Enter": case " ": {
        e.preventDefault();
        const c = toggleNote(notes, cursor.step, cursor.pitch);
        if (c) { onNoteSteps([c], `${here ? "removed" : "added"} ${noteName(cursor.pitch)} on step ${cursor.step}`); setSel(here ? S.EMPTY : new Set([S.noteKey(cursor.step, cursor.pitch)])); }
        return;
      }
      case "Delete": case "Backspace": if (target().size) { e.preventDefault(); commit(S.deleteNotes(data.steps, target()), "deleted notes"); } return;
    }
    const t = target();
    if (!t.size) return;
    const act = (r: S.NoteEditResult, label: string): void => { e.preventDefault(); commit(r, label); };
    if (e.key === "[" || e.key === "{") act(S.resizeNotes(data.steps, t, e.shiftKey ? -6 : -1), "shorter");
    if (e.key === "]" || e.key === "}") act(S.resizeNotes(data.steps, t, e.shiftKey ? 6 : 1), "longer");
    if (e.key === "-" || e.key === "_") act(S.setNoteVelocity(data.steps, t, (v) => v - 8), "softer");
    if (e.key === "=" || e.key === "+") act(S.setNoteVelocity(data.steps, t, (v) => v + 8), "louder");
    // Comma and period nudge by a sixth and carry into the next or previous step.
    if (e.key === "," || e.key === ".") {
      e.preventDefault();
      const r = S.nudgeNotes(data.steps, t, e.key === "," ? -1 : 1, 0);
      if (commit(r, e.key === "," ? "earlier" : "later") && r.selection.size === 1) { const to = S.parseNoteKey([...r.selection][0]!); if (to) move(to.step, to.note); }
    }
  };

  // ── mouse ──
  /** Pointer position: x in steps from the start (0 = start of step 1), pitch under it, and the raw row. */
  const where = (e: { clientX: number; clientY: number }): { x: number; pitch: number } => {
    const el = body.current!, r = el.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / tokenPx(el, "--size-roll-step"), 0, STEPS - 0.001), pitch: clamp(top - Math.floor((e.clientY - r.top) / tokenPx(el, "--size-roll-row")), 0, 127) };
  };
  const noteAt = (x: number, pitch: number): Note | undefined =>
    all.find((n) => n.note === pitch && x >= posOf(n) / S.SIXTHS && x < posOf(n) / S.SIXTHS + Math.max(n.gate / S.SIXTHS, RESIZE_ZONE * 2));
  const zoneOf = (n: Note, x: number): "move" | "resize" | "trim" => {
    const start = posOf(n) / S.SIXTHS, width = n.gate / S.SIXTHS;
    if (start + width - x < RESIZE_ZONE) return "resize";
    if (width >= TRIM_MIN_WIDTH && x - start < TRIM_ZONE) return "trim";
    return "move";
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    const w = where(e), n = noteAt(w.x, w.pitch), additive = e.shiftKey || e.metaKey || e.ctrlKey;
    e.currentTarget.setPointerCapture(e.pointerId);
    if (tool === "draw") {
      if (n) { commit(S.deleteNotes(data.steps, new Set([S.noteKey(n.step, n.note)])), `removed ${noteName(n.note)}`); return; }
      const u = unit(e), pos = Math.floor((w.x * S.SIXTHS) / u) * u;
      gesture.set({ kind: "draw", pos, note: w.pitch, x0: w.x, gate: DEFAULT_GATE, moved: false });
      return;
    }
    if (n) {
      const key = S.noteKey(n.step, n.note), was = live.has(key);
      move(n.step, n.note);
      if (additive && was) { setSel(new Set([...live].filter((k) => k !== key))); return; }
      setSel(additive ? new Set([...live, key]) : was ? live : new Set([key]));
      gesture.set({ kind: zoneOf(n, w.x), copy: e.altKey, down: key, wasSelected: was, additive, cx: e.clientX, cy: e.clientY, x0: w.x, p0: w.pitch, dSixths: 0, dPitch: 0, moved: false });
      return;
    }
    gesture.set({ kind: "marquee", base: additive ? live : S.EMPTY, cx: e.clientX, cy: e.clientY, x0: w.x, p0: w.pitch, x1: w.x, p1: w.pitch, moved: false });
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>): void => {
    const cur = gesture.ref.current;
    if (!cur || cur.kind === "velocity") return;
    const w = where(e);
    if (cur.kind === "marquee") { gesture.set({ ...cur, x1: w.x, p1: w.pitch, moved: cur.moved || Math.hypot(e.clientX - cur.cx, e.clientY - cur.cy) > DRAG_THRESHOLD }); return; }
    if (cur.kind === "draw") {
      const u = unit(e), end = Math.round((w.x * S.SIXTHS) / u) * u, gate = Math.max(u, end - cur.pos), moved = cur.moved || Math.abs(w.x - cur.x0) > 0.1;
      if (gate !== cur.gate || moved !== cur.moved) gesture.set({ ...cur, gate: moved ? gate : DEFAULT_GATE, moved });
      return;
    }
    const moved = cur.moved || Math.hypot(e.clientX - cur.cx, e.clientY - cur.cy) > DRAG_THRESHOLD, u = unit(e);
    const dSixths = moved ? Math.round(((w.x - cur.x0) * S.SIXTHS) / u) * u : 0, dPitch = moved && cur.kind === "move" ? w.pitch - cur.p0 : 0;
    if (moved !== cur.moved || dSixths !== cur.dSixths || dPitch !== cur.dPitch) gesture.set({ ...cur, moved, dSixths, dPitch });
  };

  const onPointerUp = (): void => {
    const cur = gesture.ref.current;
    gesture.set(null);
    if (!cur || cur.kind === "velocity") return;
    if (cur.kind === "draw") {
      const r = S.rebuildNotes(data.steps, S.EMPTY, [{ pos: cur.pos, note: cur.note, velocity: DEFAULT_VELOCITY, gate: cur.gate }]);
      if (commit(r, `drew ${noteName(cur.note)}`)) move(Math.floor(cur.pos / S.SIXTHS) + 1, cur.note);
      return;
    }
    if (cur.kind === "marquee") {
      if (cur.moved) {
        const rect = { x0: Math.min(cur.x0, cur.x1), x1: Math.max(cur.x0, cur.x1), p0: Math.min(cur.p0, cur.p1), p1: Math.max(cur.p0, cur.p1) };
        setSel(new Set([...cur.base, ...S.notesInRect(data.steps, rect)]));
      } else {
        if (!cur.base.size) setSel(S.EMPTY);
        const step = Math.floor(cur.x0) + 1;
        move(step, cur.p0);
      }
      return;
    }
    if (!cur.moved) { if (!cur.additive && live.size > 1 && cur.wasSelected) setSel(new Set([cur.down])); return; }
    if (!cur.dSixths && !cur.dPitch) return;
    if (cur.kind === "move") {
      const r = cur.copy ? copyMove(cur.dSixths, cur.dPitch) : S.moveNotes(data.steps, live, cur.dSixths, cur.dPitch);
      commit(r, cur.copy ? "copied notes" : "moved notes");
    } else if (cur.kind === "resize") commit(S.resizeNotes(data.steps, live, cur.dSixths), "length");
    else commit(S.trimNotes(data.steps, live, cur.dSixths), "start");
  };

  /** A copy of the selection `dSixths` later and `dPitch` higher, as Alt-drag makes. */
  const copyMove = (dSixths: number, dPitch: number): S.NoteEditResult => {
    const clip = S.copyNotes(data.steps, live)!;
    const at = Math.min(...all.filter((n) => live.has(S.noteKey(n.step, n.note))).map(posOf));
    return S.pasteNotes(data.steps, clip, at + dSixths, dPitch);
  };

  const onDoubleClick = (e: MouseEvent<HTMLDivElement>): void => {
    if (tool !== "select") return;
    const w = where(e), step = Math.floor(w.x) + 1, t = toggleNote(notes, step, w.pitch);
    if (t) { onNoteSteps([t], `step ${step}`); setSel(new Set()); move(step, w.pitch); }
  };

  // ── velocity stems ──
  const stemAt = (e: { clientX: number; clientY: number }): { n: Note; vel: number } | null => {
    const el = stems.current!, r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / tokenPx(el, "--size-roll-step"), vel = clamp(Math.round((1 - (e.clientY - r.top) / r.height) * 127), 1, 127);
    const near = all.filter((n) => Math.abs(posOf(n) / S.SIXTHS + 0.5 / S.SIXTHS - x) <= STEM_REACH);
    near.sort((a, b) => Math.abs(a.velocity - vel) - Math.abs(b.velocity - vel));
    return near[0] ? { n: near[0], vel } : null;
  };
  const onStemDown = (e: PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    const hit = stemAt(e);
    if (!hit) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const key = S.noteKey(hit.n.step, hit.n.note), group = live.has(key) && live.size > 1;
    if (!live.has(key)) setSel(new Set([key]));
    move(hit.n.step, hit.n.note);
    const rect = e.currentTarget.getBoundingClientRect();
    gesture.set({ kind: "velocity", keys: group ? live : new Set([key]), absolute: !group, cy: e.clientY, y0: rect.height, dv: 0, v: hit.vel });
  };
  const onStemMove = (e: PointerEvent<HTMLDivElement>): void => {
    const cur = gesture.ref.current;
    if (!cur || cur.kind !== "velocity") return;
    const r = e.currentTarget.getBoundingClientRect();
    gesture.set({ ...cur, dv: Math.round(((cur.cy - e.clientY) / cur.y0) * 127), v: clamp(Math.round((1 - (e.clientY - r.top) / r.height) * 127), 1, 127) });
  };
  const onStemUp = (): void => {
    const cur = gesture.ref.current;
    gesture.set(null);
    if (!cur || cur.kind !== "velocity") return;
    const r = S.setNoteVelocity(data.steps, cur.keys, cur.absolute ? cur.v : (v) => v + cur.dv);
    commit(r, "velocity");
  };

  // ── what is drawn ──
  const cur = gesture.state;
  const dragging = cur && (cur.kind === "move" || cur.kind === "resize" || cur.kind === "trim") && cur.moved ? cur : null;
  const trimBy = dragging?.kind === "trim" ? clamp(dragging.dSixths, -Math.min(...all.filter((n) => live.has(S.noteKey(n.step, n.note))).map(posOf)), Math.min(...all.filter((n) => live.has(S.noteKey(n.step, n.note))).map((n) => n.gate)) - 1) : 0;
  const preview = dragging && dragging.kind === "move" ? (dragging.copy ? copyMove(dragging.dSixths, dragging.dPitch) : S.moveNotes(data.steps, live, dragging.dSixths, dragging.dPitch)) : null;
  const velOf = (n: Note): number => (cur?.kind === "velocity" && cur.keys.has(S.noteKey(n.step, n.note)) ? clamp(cur.absolute ? cur.v : n.velocity + cur.dv, 1, 127) : n.velocity);
  const drawn = all.map((n) => {
    const key = S.noteKey(n.step, n.note), selected = live.has(key);
    let x = posOf(n) / S.SIXTHS, gate = n.gate;
    if (dragging && selected) {
      if (dragging.kind === "resize") gate = clamp(n.gate + dragging.dSixths, 1, 96);
      if (dragging.kind === "trim") { x = (posOf(n) + trimBy) / S.SIXTHS; gate = n.gate - trimBy; }
    }
    return { key, n, x, gate, selected, moving: !!dragging && dragging.kind === "move" && !dragging.copy && selected, vel: velOf(n) };
  });
  const ghosts = dragging && dragging.kind === "move"
    ? all.filter((n) => live.has(S.noteKey(n.step, n.note))).map((n) => ({ x: (posOf(n) + dragging.dSixths) / S.SIXTHS, note: n.note + dragging.dPitch, gate: n.gate, vel: n.velocity }))
    : cur?.kind === "draw" ? [{ x: cur.pos / S.SIXTHS, note: cur.note, gate: cur.gate, vel: DEFAULT_VELOCITY }] : [];
  const hover = cur?.kind === "move" || cur?.kind === "resize" || cur?.kind === "trim" ? (cur.moved ? cur.kind : undefined) : undefined;
  const described = here ? `${noteSpoken(here.note)}, velocity ${here.velocity}, length ${here.gate} sixths, offset ${here.micro}` : "no note";

  return (
    <section aria-label={`${track} pattern ${pattern} piano roll`} style={trackStyle(track)}>
      <div ref={roll} className="roll" tabIndex={0} role="application" data-tip="Piano roll: click or drag a box to select, drag notes to move them (Alt: copy), drag an end to resize, double-click to add or remove. The draw tool paints notes. Full keys below." aria-roledescription="piano roll" aria-label={`${track} pattern ${pattern} piano roll`}
        aria-describedby="roll-help" onKeyDown={onKeyDown} onScroll={(e) => { if (stems.current?.parentElement) stems.current.parentElement.scrollLeft = e.currentTarget.scrollLeft; }}>
        <div className="roll-keys" aria-hidden="true">
          {rows.map((n) => <div key={n} className="roll-key" data-black={isBlackKey(n)}>{n % 12 === 0 ? noteName(n) : ""}</div>)}
        </div>
        <div ref={body} className="roll-body" style={vars({ cols: STEPS })} aria-hidden="true" data-tool={tool}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => gesture.set(null)}
          data-dragging={hover} onDoubleClick={onDoubleClick}>
          {rows.map((n) => <div key={n} className="roll-row" data-black={isBlackKey(n)} />)}
          {Array.from({ length: STEPS }, (_, k) => (
            <div key={k} className="roll-col" data-beat={k % 4 === 0} data-outside={k + 1 < firstStep || k + 1 > lastStep} style={vars({ x: k })} />
          ))}
          {drawn.map((d) => (
            <div key={d.key} className="roll-note" data-selected={d.selected} data-moving={d.moving} style={vars({ x: d.x, y: top - d.n.note, w: d.gate / S.SIXTHS, vel: d.vel / 127 })} />
          ))}
          {ghosts.map((g, i) => (
            <div key={i} className="roll-note" data-ghost="true" data-refused={!!preview?.refused.length} style={vars({ x: g.x, y: top - g.note, w: g.gate / S.SIXTHS, vel: g.vel / 127 })} />
          ))}
          {playStep !== null && <div className="roll-playhead" style={vars({ x: playStep - 1 })} />}
          <div className="roll-cursor" style={vars({ x: cursor.step - 1, y: top - cursor.pitch })} />
          {cur?.kind === "marquee" && cur.moved && (
            <div className="roll-marquee" style={vars({ x: Math.min(cur.x0, cur.x1), y: top - Math.max(cur.p0, cur.p1), w: Math.abs(cur.x1 - cur.x0), h: Math.abs(cur.p1 - cur.p0) + 1 })} />
          )}
        </div>
      </div>
      <div className="velocity-lane-wrap">
        <div ref={stems} className="velocity-lane" aria-label="Velocity of each note: drag a stem" role="img" onPointerDown={onStemDown} onPointerMove={onStemMove} onPointerUp={onStemUp} onPointerCancel={() => gesture.set(null)}>
          {drawn.map((d) => <i key={d.key} className="vel-stem" data-selected={d.selected} style={vars({ x: d.x, level: d.vel / 127 })} />)}
        </div>
        <AutomationLanes projectId={projectId} version={version} track={track} pattern={pattern} onLaneEdit={onLaneEdit} />
      </div>
      <p className="visually-hidden" aria-live="polite">Step {cursor.step}, {noteSpoken(cursor.pitch)}: {described}{live.size > 1 ? `. ${live.size} notes selected` : ""}</p>
      <p id="roll-help" className="hint">
        Click a note or drag a box to select (Shift or Cmd adds). Drag a note to move it (Alt: copy), its end to change its length, its start to trim it. Double-click adds or removes a note; drag a stem below to set velocity.
        Keys: arrows move the cursor (Shift: octave; Shift+Left/Right extend the selection), Enter adds or removes a note, Alt+arrows move the selection, [ and ] change its length (Shift: a step), − and = its velocity,
        comma and period nudge it by a sixth, Cmd+U snaps to the step, Delete removes, Cmd+A/C/X/V/D select all, copy, cut, paste, duplicate, Esc clears.
      </p>
    </section>
  );
}
