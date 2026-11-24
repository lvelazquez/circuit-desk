// The four drums of a pattern as lanes on the same timeline as the piano roll. A step is six slots wide
// (one per sixth); a lit slot is a sixth that sounds, its height the hit's velocity. Edit with the mouse the
// way a DAW does: click or marquee to select (Shift or Cmd adds), drag to move hits in time and between
// drums (Alt-drag copies), double-click a step to add a hit, Alt-click a sixth to switch it, draw with the
// draw tool; or from the keyboard (see the hint). Every group edit is one undoable change.
import { useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import type { DrumStepIn, DrumTrackName, StepEdit } from "@circuit-desk/core-service";
import { getHitClip, setHitClip } from "./clipboard.ts";
import type { DrumPatternData } from "./desk.ts";
import { clamp, STEPS } from "./model.ts";
import { usePlaySteps } from "./playheads.ts";
import * as S from "./selection.ts";
import { DRUM_NAMES, trackStyle } from "./tracks.ts";
import { DRAG_THRESHOLD, useGesture } from "./ui/useGesture.ts";

export type Tool = "select" | "draw";

const vars = (v: Record<string, number>): CSSProperties => Object.fromEntries(Object.entries(v).map(([k, x]) => [`--${k}`, String(x)])) as CSSProperties;
const tokenPx = (el: Element, name: string): number => parseFloat(getComputedStyle(el).getPropertyValue(name)) || 1;
/** Drum 1–4 are tracks 4–7 in the playhead store. */
const DRUM_TRACKS = [4, 5, 6, 7] as const;
const ORDER: readonly string[] = DRUM_NAMES;

type G =
  | { kind: "move"; copy: boolean; down: string; wasSelected: boolean; shift: boolean; cx: number; cy: number; x0: number; row0: number; dSixths: number; dRows: number; moved: boolean }
  | { kind: "marquee"; base: S.Selection; cx: number; cy: number; x0: number; y0: number; x1: number; y1: number; moved: boolean }
  | { kind: "paint"; erase: boolean; cells: Map<string, S.PaintCell> };

const toStepEdits = (edits: readonly S.DrumEdit[], pattern: number): StepEdit[] =>
  edits.map((e) => ({ kind: "drums", drum: e.drum as DrumTrackName, pattern, steps: e.steps }));

export function DrumLanes({ pattern, drums, selected, tool, snap, onSelect, onDrumSteps, onEdits, onNotice }: {
  pattern: number; drums: readonly DrumPatternData[]; selected: { drum: DrumTrackName; step: number } | null;
  tool: Tool;
  /** Sixths one snap unit is: 6 = a whole step, 1 = a sixth. Holding Cmd or Ctrl while dragging snaps to a sixth. */
  snap: number;
  onSelect: (drum: DrumTrackName, step: number) => void;
  onDrumSteps: (drum: DrumTrackName, steps: DrumStepIn[], label: string) => void;
  onEdits: (edits: StepEdit[], label: string) => void;
  onNotice: (text: string) => void;
}) {
  const playSteps = usePlaySteps(DRUM_TRACKS, pattern);
  const data: S.DrumData = new Map(DRUM_NAMES.map((n, r) => [n, drums[r]?.steps ?? []]));
  const [sel, setSel] = useState<S.Selection>(S.EMPTY);
  const [cursor, setCursor] = useState<{ row: number; step: number }>(() => ({ row: Math.max(0, DRUM_NAMES.indexOf(selected?.drum ?? "Drum 1")), step: selected?.step ?? 1 }));
  const gesture = useGesture<G>();
  const body = useRef<HTMLDivElement | null>(null);

  // A selection holds only hits that still exist (after an undo, a delete, a switch of pattern).
  const live = new Set([...sel].filter((k) => { const h = S.parseHitKey(k); return !!h && !!data.get(h.drum)?.some((x) => x.step === h.step); }));
  const hitAt = (row: number, sixth: number): { key: string; step: number; k: number } | null => {
    const step = Math.floor(sixth / S.SIXTHS) + 1, k = (sixth % S.SIXTHS) + 1;
    const h = data.get(DRUM_NAMES[row]!)?.find((x) => x.step === step && x.microSteps.includes(k));
    return h ? { key: S.hitKey(DRUM_NAMES[row]!, step), step, k } : null;
  };
  const geom = (e: { clientX: number; clientY: number }): { x: number; yf: number; row: number; sixth: number } => {
    const el = body.current!, r = el.getBoundingClientRect();
    const x = clamp((e.clientX - r.left) / tokenPx(el, "--size-roll-step"), 0, STEPS - 0.0001), yf = clamp((e.clientY - r.top) / tokenPx(el, "--size-drum-lane"), 0, DRUM_NAMES.length - 0.0001);
    return { x, yf, row: Math.floor(yf), sixth: Math.floor(x * S.SIXTHS) };
  };
  const unit = (e: { metaKey: boolean; ctrlKey: boolean }): number => (e.metaKey || e.ctrlKey ? 1 : snap);
  const focusCell = (row: number, step: number): void => { setCursor({ row, step }); onSelect(DRUM_NAMES[row]!, step); };

  const commit = (r: S.DrumEditResult, label: string): boolean => {
    if (r.refused.length) { onNotice(`Not done: ${r.refused[0]}`); return false; }
    if (!r.edits.length) return false;
    onEdits(toStepEdits(r.edits, pattern), label);
    setSel(r.selection);
    if (r.replaced.length) onNotice(`${label}: replaced ${r.replaced.length} existing hit${r.replaced.length === 1 ? "" : "s"}`);
    return true;
  };

  // ── mouse ──
  const onPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    const g = geom(e), hit = hitAt(g.row, g.sixth), additive = e.shiftKey || e.metaKey || e.ctrlKey;
    e.currentTarget.setPointerCapture(e.pointerId);
    focusCell(g.row, Math.floor(g.sixth / S.SIXTHS) + 1);
    if (tool === "draw") {
      const cell = { drum: DRUM_NAMES[g.row]!, step: Math.floor(g.sixth / S.SIXTHS) + 1, sixth: (g.sixth % S.SIXTHS) + 1 };
      gesture.set({ kind: "paint", erase: !!hit, cells: new Map([[`${cell.drum}:${g.sixth}`, cell]]) });
      return;
    }
    if (hit) {
      const was = live.has(hit.key);
      if (additive && was) { setSel(new Set([...live].filter((k) => k !== hit.key))); return; }
      const next = additive ? new Set([...live, hit.key]) : was ? live : new Set([hit.key]);
      setSel(next);
      gesture.set({ kind: "move", copy: e.altKey, down: hit.key, wasSelected: was, shift: additive, cx: e.clientX, cy: e.clientY, x0: g.x, row0: g.row, dSixths: 0, dRows: 0, moved: false });
      return;
    }
    if (e.altKey) {
      // Alt-click on an empty sixth switches it on (Alt-click on a lit one is a copy-drag, above).
      const step = Math.floor(g.sixth / S.SIXTHS) + 1;
      const have = data.get(DRUM_NAMES[g.row]!)?.find((h) => h.step === step);
      onDrumSteps(DRUM_NAMES[g.row]!, [S.toggleSixth(have, step, (g.sixth % S.SIXTHS) + 1)], `${DRUM_NAMES[g.row]} step ${step} sixth ${(g.sixth % S.SIXTHS) + 1}`);
      return;
    }
    gesture.set({ kind: "marquee", base: additive ? live : S.EMPTY, cx: e.clientX, cy: e.clientY, x0: g.x, y0: g.yf, x1: g.x, y1: g.yf, moved: false });
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>): void => {
    const cur = gesture.ref.current;
    if (!cur) return;
    const g = geom(e);
    if (cur.kind === "move") {
      const moved = cur.moved || Math.hypot(e.clientX - cur.cx, e.clientY - cur.cy) > DRAG_THRESHOLD;
      const u = unit(e), dSixths = moved ? Math.round(((g.x - cur.x0) * S.SIXTHS) / u) * u : 0, dRows = moved ? g.row - cur.row0 : 0;
      if (moved !== cur.moved || dSixths !== cur.dSixths || dRows !== cur.dRows) gesture.set({ ...cur, moved, dSixths, dRows });
    } else if (cur.kind === "marquee") {
      gesture.set({ ...cur, x1: g.x, y1: g.yf, moved: cur.moved || Math.hypot(e.clientX - cur.cx, e.clientY - cur.cy) > DRAG_THRESHOLD });
    } else {
      const k = `${DRUM_NAMES[g.row]}:${g.sixth}`;
      if (!cur.cells.has(k)) { cur.cells.set(k, { drum: DRUM_NAMES[g.row]!, step: Math.floor(g.sixth / S.SIXTHS) + 1, sixth: (g.sixth % S.SIXTHS) + 1 }); gesture.set({ ...cur, cells: new Map(cur.cells) }); }
    }
  };

  const onPointerUp = (): void => {
    const cur = gesture.ref.current;
    gesture.set(null);
    if (!cur) return;
    if (cur.kind === "paint") {
      const edits = S.paintHits(data, [...cur.cells.values()], cur.erase, snap === 1);
      if (edits.length) onEdits(toStepEdits(edits, pattern), cur.erase ? "erased hits" : "drew hits");
    } else if (cur.kind === "marquee") {
      if (cur.moved) {
        const rect = { x0: Math.min(cur.x0, cur.x1), x1: Math.max(cur.x0, cur.x1), r0: Math.floor(Math.min(cur.y0, cur.y1)), r1: Math.floor(Math.max(cur.y0, cur.y1)) };
        setSel(new Set([...cur.base, ...S.hitsInRect(data, ORDER, rect)]));
      } else if (!cur.base.size) setSel(S.EMPTY);
    } else if (cur.moved) {
      if (cur.dSixths || cur.dRows) {
        const r = cur.copy ? copyMove(cur.dSixths, cur.dRows) : S.moveHits(data, ORDER, live, cur.dSixths, cur.dRows);
        commit(r, cur.copy ? "copied hits" : "moved hits");
      }
    } else if (!cur.shift && live.size > 1 && cur.wasSelected) setSel(new Set([cur.down]));
  };

  /** A copy of the selection `dSixths` later and `dRows` drums down, as Alt-drag makes. */
  const copyMove = (dSixths: number, dRows: number): S.DrumEditResult => {
    const clip = S.copyHits(data, ORDER, live)!;
    const ev = [...live].flatMap((k) => { const h = S.parseHitKey(k)!; const hit = data.get(h.drum)!.find((x) => x.step === h.step)!; return hit.microSteps.map((m) => ({ pos: S.posOf(h.step, m - 1), row: ORDER.indexOf(h.drum) })); });
    return S.pasteHits(data, ORDER, clip, Math.min(...ev.map((x) => x.pos)) + dSixths, Math.min(...ev.map((x) => x.row)) + dRows);
  };

  const onDoubleClick = (e: MouseEvent<HTMLDivElement>): void => {
    if (tool !== "select") return;
    const g = geom(e), step = Math.floor(g.sixth / S.SIXTHS) + 1, hit = hitAt(g.row, g.sixth);
    const have = data.get(DRUM_NAMES[g.row]!)?.find((h) => h.step === step);
    // On a lit sixth the hit goes; on an empty step a hit comes (on the sixth under the pointer when snapping to sixths).
    if (hit) onDrumSteps(DRUM_NAMES[g.row]!, [{ step, velocity: 0 }], `removed ${DRUM_NAMES[g.row]} step ${step}`);
    else if (!have) onDrumSteps(DRUM_NAMES[g.row]!, [{ step, velocity: 100, microSteps: [snap === 1 ? (g.sixth % S.SIXTHS) + 1 : 1] }], `${DRUM_NAMES[g.row]} step ${step}`);
  };

  // ── keyboard ──
  const cursorHit = data.get(DRUM_NAMES[cursor.row]!)?.find((h) => h.step === cursor.step);
  const here = cursorHit ? S.hitKey(DRUM_NAMES[cursor.row]!, cursor.step) : null;
  const target = (): S.Selection => (live.size ? live : here ? new Set([here]) : S.EMPTY);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === "Escape") { if (gesture.ref.current) gesture.set(null); else setSel(S.EMPTY); return; }
    const mod = e.metaKey || e.ctrlKey, key = e.key.toLowerCase();
    if (mod) {
      if (key === "a") { e.preventDefault(); setSel(S.allHits(data)); return; }
      if (key === "c" || key === "x") {
        const clip = S.copyHits(data, ORDER, target());
        if (!clip) return;
        e.preventDefault(); setHitClip(clip);
        if (key === "x") commit(S.deleteHits(data, ORDER, target()), "cut hits"); else onNotice(`Copied ${target().size} hit${target().size === 1 ? "" : "s"}`);
        return;
      }
      if (key === "v") {
        const clip = getHitClip();
        if (!clip) return;
        e.preventDefault(); commit(S.pasteHits(data, ORDER, clip, S.posOf(cursor.step, 0), cursor.row), "pasted hits");
        return;
      }
      if (key === "d") { e.preventDefault(); if (target().size) commit(S.duplicateHits(data, ORDER, target()), "duplicated hits"); return; }
      return;
    }
    if (e.key.startsWith("Arrow")) {
      e.preventDefault();
      const dx = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0, dy = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
      if (e.altKey && target().size) {
        // Alt + arrows move the selection: a step (Shift: a sixth) sideways, a drum up or down.
        commit(S.moveHits(data, ORDER, target(), dx * (e.shiftKey ? 1 : S.SIXTHS), dy), "moved hits");
        if (dy || dx) setCursor((c) => ({ row: clamp(c.row + dy, 0, 3), step: clamp(c.step + (e.shiftKey ? 0 : dx), 1, STEPS) }));
        return;
      }
      const row = clamp(cursor.row + dy, 0, DRUM_NAMES.length - 1), step = clamp(cursor.step + dx, 1, STEPS);
      focusCell(row, step);
      const k = S.hitKey(DRUM_NAMES[row]!, step);
      if (e.shiftKey) setSel(new Set([...live, ...(here ? [here] : []), ...(data.get(DRUM_NAMES[row]!)?.some((h) => h.step === step) ? [k] : [])]));
      else setSel(data.get(DRUM_NAMES[row]!)?.some((h) => h.step === step) ? new Set([k]) : S.EMPTY);
      return;
    }
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onDrumSteps(DRUM_NAMES[cursor.row]!, [{ step: cursor.step, velocity: cursorHit ? 0 : 100 }], `${DRUM_NAMES[cursor.row]} step ${cursor.step}`); return; }
    if (/^[1-6]$/.test(e.key)) { e.preventDefault(); onDrumSteps(DRUM_NAMES[cursor.row]!, [S.toggleSixth(cursorHit, cursor.step, Number(e.key))], `${DRUM_NAMES[cursor.row]} step ${cursor.step} sixth ${e.key}`); return; }
    if (e.key === "Delete" || e.key === "Backspace") { if (target().size) { e.preventDefault(); commit(S.deleteHits(data, ORDER, target()), "deleted hits"); } return; }
    if ((e.key === "-" || e.key === "=" || e.key === "+" || e.key === "_") && target().size) {
      e.preventDefault();
      const d = e.key === "-" || e.key === "_" ? -8 : 8;
      const r = S.setHitVelocity(data, target(), (v) => v + d);
      onEdits(toStepEdits(r.edits, pattern), d < 0 ? "softer" : "louder");
    }
  };

  // ── drawing ──
  const cur = gesture.state;
  const preview = cur?.kind === "move" && cur.moved && (cur.dSixths || cur.dRows) ? (cur.copy ? copyMove(cur.dSixths, cur.dRows) : S.moveHits(data, ORDER, live, cur.dSixths, cur.dRows)) : null;
  const ghosts = preview ? preview.edits.flatMap((e) => e.steps.filter((s) => s.velocity > 0).flatMap((s) => (s.microSteps ?? [1]).map((k) => ({ row: ORDER.indexOf(e.drum), x: s.step - 1 + (k - 1) / S.SIXTHS, vel: s.velocity })))) : [];
  const moving = cur?.kind === "move" && cur.moved && !cur.copy;
  const described = cursorHit
    ? `${DRUM_NAMES[cursor.row]} step ${cursor.step}: hit, velocity ${cursorHit.velocity}, micro-steps ${cursorHit.microSteps.join(", ")}, probability ${cursorHit.probability} of 7`
    : `${DRUM_NAMES[cursor.row]} step ${cursor.step}: empty`;

  return (
    <section aria-label={`Drums, pattern ${pattern}`}>
      <div className="drum-scroll">
        <div className="drum-editor" tabIndex={0} role="application" aria-roledescription="drum lanes" aria-label={`Drums, pattern ${pattern}`} aria-describedby="drum-grid-help"
          data-tip="Drum lanes: click or drag a box to select, drag hits to move them (Alt: copy), double-click to add or remove a hit, Alt-click a sixth to switch it. The draw tool paints hits. Full keys below." onKeyDown={onKeyDown}>
          <div className="drum-names" aria-hidden="true">
            {DRUM_NAMES.map((n) => <div key={n} className="drum-name" style={trackStyle(n)}>{n}</div>)}
          </div>
          <div ref={body} className="drum-body" data-tool={tool} data-dragging={cur?.kind === "move" && cur.moved ? "move" : undefined} aria-hidden="true"
            onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => gesture.set(null)}
            onDoubleClick={onDoubleClick}>
            {DRUM_NAMES.map((n) => <div key={n} className="drum-lane-bg" />)}
            {Array.from({ length: STEPS }, (_, k) => <div key={k} className="roll-col" data-beat={k % 4 === 0} style={vars({ x: k })} />)}
            {DRUM_NAMES.flatMap((n, r) => (data.get(n) ?? []).flatMap((h) => h.microSteps.map((k) => (
              <div key={`${n}-${h.step}-${k}`} className="drum-sixth" style={{ ...trackStyle(n), ...vars({ x: h.step - 1 + (k - 1) / S.SIXTHS, y: r, vel: h.velocity / 127 }) }}
                data-selected={live.has(S.hitKey(n, h.step))} data-moving={moving && live.has(S.hitKey(n, h.step))} data-chance={h.probability < 7} />
            ))))}
            {ghosts.map((g, i) => <div key={i} className="drum-sixth" data-ghost="true" data-refused={!!preview?.refused.length} style={{ ...trackStyle(DRUM_NAMES[g.row] ?? "Drum 1"), ...vars({ x: g.x, y: g.row, vel: g.vel / 127 }) }} />)}
            {playSteps.map((p, r) => typeof p !== "number" ? null : <div key={r} className="drum-playhead" style={vars({ x: p - 1, y: r })} />)}
            <div className="drum-cursor" style={vars({ x: cursor.step - 1, y: cursor.row })} />
            {cur?.kind === "marquee" && cur.moved && <div className="drum-marquee" style={vars({ x: Math.min(cur.x0, cur.x1), y: Math.min(cur.y0, cur.y1), w: Math.abs(cur.x1 - cur.x0), h: Math.abs(cur.y1 - cur.y0) })} />}
          </div>
        </div>
      </div>
      <p className="visually-hidden" aria-live="polite">{described}{live.size ? `. ${live.size} selected` : ""}</p>
      <p id="drum-grid-help" className="hint">
        Each step is six slots; lit slots are the sixths that sound, taller is louder. Click a hit or drag a box to select (Shift or Cmd adds); drag to move (Alt: copy); double-click adds or removes a hit; Alt-click switches one sixth.
        Keys: arrows move the cursor (Shift: extend the selection), Enter adds or removes a hit, 1–6 switch a sixth, Alt+arrows move the selection (Alt+Shift: by a sixth), − and = change velocity, Delete removes, Cmd+A/C/X/V/D select all, copy, cut, paste, duplicate, Esc clears.
      </p>
    </section>
  );
}
