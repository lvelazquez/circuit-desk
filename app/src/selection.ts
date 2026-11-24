// The Editor's selection and group-edit model, pure and free of React so it can be tested without a window.
//
// Time is counted in sixths of a step on one axis, 0–191: a note starts at `(step-1)*6 + micro`, and a drum
// hit is one event for each of its lit sixths. Every edit (move, copy, paste, nudge, trim) is "take these
// events out, put those events in" and goes through one rebuild step, so a micro-step carried past 5 lands
// on the next step and nothing is ever written that the device cannot hold. Each function returns the
// service payloads plus the refusals (a 7th note, a pitch twice on a step, off the 32-step grid); a result
// with refusals is shown, never committed.
import type { DrumStepIn, DrumStepOut, NoteOut, NoteStepIn, NoteStepOut } from "@circuit-desk/core-service";
import { MAX_NOTES, STEPS, clamp, noteName } from "./model.ts";

export const SIXTHS = 6;
export const TOTAL = STEPS * SIXTHS;
export type Selection = ReadonlySet<string>;
export const EMPTY: Selection = new Set();

export const noteKey = (step: number, note: number): string => `n${step}:${note}`;
export const hitKey = (drum: string, step: number): string => `d${drum}:${step}`;
export function parseNoteKey(k: string): { step: number; note: number } | null {
  const m = /^n(\d+):(\d+)$/.exec(k);
  return m ? { step: Number(m[1]), note: Number(m[2]) } : null;
}
export function parseHitKey(k: string): { drum: string; step: number } | null {
  const m = /^d(.+):(\d+)$/.exec(k);
  return m ? { drum: m[1]!, step: Number(m[2]) } : null;
}

/** Where a note starts, in sixths from the pattern start. */
export const posOf = (step: number, micro: number): number => (step - 1) * SIXTHS + micro;
const stepAt = (pos: number): number => Math.floor(pos / SIXTHS) + 1;
const roundUpToStep = (sixths: number): number => Math.max(SIXTHS, Math.ceil(sixths / SIXTHS) * SIXTHS);

// ───────────────────────────── note tracks ─────────────────────────────

export interface PlacedNote { pos: number; note: number; velocity: number; gate: number }
export interface NoteEditResult { steps: NoteStepIn[]; selection: Set<string>; refused: string[] }

const sameNotes = (a: readonly NoteOut[], b: readonly NoteOut[]): boolean => {
  if (a.length !== b.length) return false;
  const s = (l: readonly NoteOut[]) => [...l].sort((x, y) => x.note - y.note).map((n) => `${n.note}/${n.velocity}/${n.gate}/${n.micro}`).join(",");
  return s(a) === s(b);
};

/** Takes the `removed` notes out and puts the `placed` ones in; the one place note limits are enforced. */
export function rebuildNotes(steps: readonly NoteStepOut[], removed: Selection, placed: readonly PlacedNote[]): NoteEditResult {
  const orig = new Map(steps.map((s) => [s.step, s.notes]));
  const next = new Map<number, NoteOut[]>();
  const touched = new Set<number>();
  for (const s of steps) {
    const keep = s.notes.filter((n) => !removed.has(noteKey(s.step, n.note)));
    next.set(s.step, keep.map((n) => ({ ...n })));
    if (keep.length !== s.notes.length) touched.add(s.step);
  }
  const refused: string[] = [];
  const selection = new Set<string>();
  for (const p of placed) {
    const step = stepAt(p.pos);
    if (p.pos < 0 || p.pos >= TOTAL) { refused.push(`${noteName(p.note)} would fall off the pattern (steps 1–${STEPS})`); continue; }
    if (p.note < 0 || p.note > 127) { refused.push(`pitch ${p.note} is outside 0–127`); continue; }
    const list = next.get(step) ?? [];
    if (list.some((n) => n.note === p.note)) { refused.push(`${noteName(p.note)} is already on step ${step}`); continue; }
    if (list.length >= MAX_NOTES) { refused.push(`step ${step} already holds ${MAX_NOTES} notes`); continue; }
    list.push({ note: p.note, velocity: clamp(Math.round(p.velocity), 1, 127), gate: clamp(Math.round(p.gate), 1, 96), micro: p.pos % SIXTHS });
    next.set(step, list); touched.add(step); selection.add(noteKey(step, p.note));
  }
  const out: NoteStepIn[] = [];
  for (const step of [...touched].sort((a, b) => a - b)) {
    const now = next.get(step) ?? [];
    if (!sameNotes(orig.get(step) ?? [], now)) out.push({ step, notes: now });
  }
  return { steps: out, selection, refused };
}

const selectedNotes = (steps: readonly NoteStepOut[], sel: Selection): Array<PlacedNote & { step: number; micro: number }> =>
  steps.flatMap((s) => s.notes.filter((n) => sel.has(noteKey(s.step, n.note))).map((n) => ({ step: s.step, micro: n.micro, pos: posOf(s.step, n.micro), note: n.note, velocity: n.velocity, gate: n.gate })));

const toPlaced = ({ pos, note, velocity, gate }: PlacedNote): PlacedNote => ({ pos, note, velocity, gate });

/** Moves the selected notes by `dSixths` in time and `dPitch` semitones. */
export function moveNotes(steps: readonly NoteStepOut[], sel: Selection, dSixths: number, dPitch: number): NoteEditResult {
  return rebuildNotes(steps, sel, selectedNotes(steps, sel).map((n) => ({ ...toPlaced(n), pos: n.pos + dSixths, note: n.note + dPitch })));
}

export function deleteNotes(steps: readonly NoteStepOut[], sel: Selection): NoteEditResult {
  return { ...rebuildNotes(steps, sel, []), selection: new Set() };
}

/** Longer or shorter by `dGate` sixths (1–96), each note by the same amount. */
export function resizeNotes(steps: readonly NoteStepOut[], sel: Selection, dGate: number): NoteEditResult {
  return rebuildNotes(steps, sel, selectedNotes(steps, sel).map((n) => ({ ...toPlaced(n), gate: clamp(n.gate + dGate, 1, 96) })));
}

/** Moves the start by `dSixths`, keeping the end: the whole group by one amount, limited so the shortest keeps 1 sixth. */
export function trimNotes(steps: readonly NoteStepOut[], sel: Selection, dSixths: number): NoteEditResult {
  const list = selectedNotes(steps, sel);
  if (!list.length) return { steps: [], selection: new Set(), refused: [] };
  const d = clamp(dSixths, -Math.min(...list.map((n) => n.pos)), Math.min(...list.map((n) => n.gate)) - 1);
  return rebuildNotes(steps, sel, list.map((n) => ({ ...toPlaced(n), pos: n.pos + d, gate: n.gate - d })));
}

/** Velocity of the selected notes: a function of the old value (a relative drag, a ramp) or a fixed value. */
export function setNoteVelocity(steps: readonly NoteStepOut[], sel: Selection, to: number | ((old: number, i: number, count: number) => number)): NoteEditResult {
  const list = selectedNotes(steps, sel).sort((a, b) => a.pos - b.pos);
  return rebuildNotes(steps, sel, list.map((n, i) => ({ ...toPlaced(n), velocity: typeof to === "number" ? to : to(n.velocity, i, list.length) })));
}

/** Snaps every selected note's start to its step (micro 0). */
export function quantizeNotes(steps: readonly NoteStepOut[], sel: Selection): NoteEditResult {
  return rebuildNotes(steps, sel, selectedNotes(steps, sel).map((n) => ({ ...toPlaced(n), pos: (n.step - 1) * SIXTHS })));
}

/** Moves the selected notes' start by one sixth at a time, carrying into the next or previous step. */
export const nudgeNotes = moveNotes;

export interface NoteClip { kind: "notes"; items: Array<{ pos: number; note: number; velocity: number; gate: number }>; span: number }

export function copyNotes(steps: readonly NoteStepOut[], sel: Selection): NoteClip | null {
  const list = selectedNotes(steps, sel);
  if (!list.length) return null;
  const at = Math.min(...list.map((n) => n.pos));
  return { kind: "notes", items: list.map((n) => ({ pos: n.pos - at, note: n.note, velocity: n.velocity, gate: n.gate })), span: roundUpToStep(Math.max(...list.map((n) => n.pos + n.gate)) - at) };
}

/** Puts a clip's notes in with its first note at sixth `at`, transposed by `dPitch`. */
export function pasteNotes(steps: readonly NoteStepOut[], clip: NoteClip, at: number, dPitch = 0): NoteEditResult {
  return rebuildNotes(steps, EMPTY, clip.items.map((i) => ({ pos: at + i.pos, note: i.note + dPitch, velocity: i.velocity, gate: i.gate })));
}

/** A copy placed right after the selection, as long as the selection (to a whole step). */
export function duplicateNotes(steps: readonly NoteStepOut[], sel: Selection): NoteEditResult {
  const clip = copyNotes(steps, sel);
  if (!clip) return { steps: [], selection: new Set(), refused: [] };
  const at = Math.min(...selectedNotes(steps, sel).map((n) => n.pos));
  return pasteNotes(steps, clip, at + clip.span);
}

export interface NoteRect { x0: number; x1: number; p0: number; p1: number }

/** The notes a marquee touches. x in steps from the pattern start (0–32, fractions allowed), pitch inclusive. */
export function notesInRect(steps: readonly NoteStepOut[], r: NoteRect): Set<string> {
  const out = new Set<string>();
  for (const s of steps) for (const n of s.notes) {
    const x = s.step - 1 + n.micro / SIXTHS, end = x + n.gate / SIXTHS;
    if (end > r.x0 && x < r.x1 && n.note >= r.p0 && n.note <= r.p1) out.add(noteKey(s.step, n.note));
  }
  return out;
}

export function allNotes(steps: readonly NoteStepOut[]): Set<string> {
  return new Set(steps.flatMap((s) => s.notes.map((n) => noteKey(s.step, n.note))));
}

// ───────────────────────────── drum tracks ─────────────────────────────

/** Drum data by drum name (Drum 1 … Drum 4); a drum with no hits has an empty list. */
export type DrumData = ReadonlyMap<string, readonly DrumStepOut[]>;
/** One lit sixth of a hit, with the hit's own settings. */
export interface PlacedHit { drum: string; pos: number; velocity: number; probability: number; sampleFlip: number | null }
export interface DrumEdit { drum: string; steps: DrumStepIn[] }
export interface DrumEditResult { edits: DrumEdit[]; selection: Set<string>; refused: string[]; /** Hits written over by a move or paste. */ replaced: string[] }

const eventsOf = (drum: string, h: DrumStepOut): PlacedHit[] =>
  h.microSteps.map((k) => ({ drum, pos: posOf(h.step, k - 1), velocity: h.velocity, probability: h.probability, sampleFlip: h.sampleFlip }));

/**
 * Takes the `removed` hits out and puts the `placed` events in. Events are grouped by the step they land
 * on and become one hit there (the loudest velocity, the first one's probability and sample, the union of
 * the sixths); a hit already on that step is replaced.
 */
export function rebuildHits(data: DrumData, order: readonly string[], removed: Selection, placed: readonly PlacedHit[]): DrumEditResult {
  const edits = new Map<string, Map<number, DrumStepIn>>();
  const put = (drum: string, s: DrumStepIn) => { const m = edits.get(drum) ?? new Map<number, DrumStepIn>(); m.set(s.step, s); edits.set(drum, m); };
  for (const [drum, hits] of data) for (const h of hits) if (removed.has(hitKey(drum, h.step))) put(drum, { step: h.step, velocity: 0 });

  const refused: string[] = [], replaced: string[] = [], selection = new Set<string>();
  const groups = new Map<string, { drum: string; step: number; ev: PlacedHit[] }>();
  for (const p of placed) {
    if (!order.includes(p.drum)) { refused.push("a hit would leave the four drum lanes"); continue; }
    if (p.pos < 0 || p.pos >= TOTAL) { refused.push(`a hit on ${p.drum} would fall off the pattern (steps 1–${STEPS})`); continue; }
    const step = stepAt(p.pos), k = `${p.drum}:${step}`;
    const g = groups.get(k) ?? { drum: p.drum, step, ev: [] };
    g.ev.push(p); groups.set(k, g);
  }
  for (const g of groups.values()) {
    const first = g.ev[0]!;
    const sixths = [...new Set(g.ev.map((e) => (e.pos % SIXTHS) + 1))].sort((a, b) => a - b);
    const existing = data.get(g.drum)?.find((h) => h.step === g.step);
    if (existing && !removed.has(hitKey(g.drum, g.step))) replaced.push(hitKey(g.drum, g.step));
    put(g.drum, { step: g.step, velocity: Math.max(...g.ev.map((e) => e.velocity)), probability: first.probability, sampleFlip: first.sampleFlip, microSteps: sixths });
    selection.add(hitKey(g.drum, g.step));
  }
  return { edits: [...edits].map(([drum, m]) => ({ drum, steps: [...m.values()].sort((a, b) => a.step - b.step) })), selection, refused, replaced };
}

const selectedHits = (data: DrumData, sel: Selection): Array<{ drum: string; hit: DrumStepOut }> =>
  [...data].flatMap(([drum, hits]) => hits.filter((h) => sel.has(hitKey(drum, h.step))).map((hit) => ({ drum, hit })));

/** Moves the selected hits `dSixths` in time and `dRows` drums down (negative: up). */
export function moveHits(data: DrumData, order: readonly string[], sel: Selection, dSixths: number, dRows: number): DrumEditResult {
  const placed = selectedHits(data, sel).flatMap(({ drum, hit }) => {
    const row = order.indexOf(drum) + dRows;
    return eventsOf(order[row] ?? `row ${row}`, hit).map((e) => ({ ...e, pos: e.pos + dSixths }));
  });
  return rebuildHits(data, order, sel, placed);
}

export function deleteHits(data: DrumData, order: readonly string[], sel: Selection): DrumEditResult {
  return { ...rebuildHits(data, order, sel, []), selection: new Set() };
}

/** Velocity of the selected hits (1–127): a fixed value or a function of the old one. */
export function setHitVelocity(data: DrumData, sel: Selection, to: number | ((old: number, i: number, count: number) => number)): DrumEditResult {
  const list = selectedHits(data, sel).sort((a, b) => a.hit.step - b.hit.step);
  const edits = new Map<string, DrumStepIn[]>();
  list.forEach(({ drum, hit }, i) => {
    const v = clamp(Math.round(typeof to === "number" ? to : to(hit.velocity, i, list.length)), 1, 127);
    edits.set(drum, [...(edits.get(drum) ?? []), { step: hit.step, velocity: v }]);
  });
  return { edits: [...edits].map(([drum, steps]) => ({ drum, steps })), selection: new Set(sel), refused: [], replaced: [] };
}

export function setHitProbability(data: DrumData, sel: Selection, probability: number): DrumEditResult {
  const edits = new Map<string, DrumStepIn[]>();
  for (const { drum, hit } of selectedHits(data, sel)) edits.set(drum, [...(edits.get(drum) ?? []), { step: hit.step, velocity: hit.velocity, probability: clamp(Math.round(probability), 0, 7) }]);
  return { edits: [...edits].map(([drum, steps]) => ({ drum, steps })), selection: new Set(sel), refused: [], replaced: [] };
}

export interface HitClip { kind: "drums"; items: Array<{ row: number; pos: number; velocity: number; probability: number; sampleFlip: number | null }>; rows: number; span: number }

export function copyHits(data: DrumData, order: readonly string[], sel: Selection): HitClip | null {
  const list = selectedHits(data, sel);
  if (!list.length) return null;
  const ev = list.flatMap(({ drum, hit }) => eventsOf(drum, hit));
  const at = Math.min(...ev.map((e) => e.pos)), row0 = Math.min(...ev.map((e) => order.indexOf(e.drum)));
  return {
    kind: "drums", rows: Math.max(...ev.map((e) => order.indexOf(e.drum))) - row0 + 1,
    items: ev.map((e) => ({ row: order.indexOf(e.drum) - row0, pos: e.pos - at, velocity: e.velocity, probability: e.probability, sampleFlip: e.sampleFlip })),
    span: roundUpToStep(Math.max(...ev.map((e) => e.pos)) - at + 1),
  };
}

/** Puts a clip in with its first sixth at `at` and its top drum on lane `row` (0 = Drum 1). */
export function pasteHits(data: DrumData, order: readonly string[], clip: HitClip, at: number, row: number): DrumEditResult {
  const placed = clip.items.map((i) => ({ drum: order[row + i.row] ?? `row ${row + i.row}`, pos: at + i.pos, velocity: i.velocity, probability: i.probability, sampleFlip: i.sampleFlip }));
  return rebuildHits(data, order, EMPTY, placed);
}

export function duplicateHits(data: DrumData, order: readonly string[], sel: Selection): DrumEditResult {
  const clip = copyHits(data, order, sel);
  if (!clip) return { edits: [], selection: new Set(), refused: [], replaced: [] };
  const ev = selectedHits(data, sel).flatMap(({ drum, hit }) => eventsOf(drum, hit));
  const row = Math.min(...ev.map((e) => order.indexOf(e.drum)));
  return pasteHits(data, order, clip, Math.min(...ev.map((e) => e.pos)) + clip.span, row);
}

/** One sixth switched on or off in a hit (or a new hit, if the step is empty); the last sixth off removes the hit. */
export function toggleSixth(hit: DrumStepOut | undefined, step: number, sixth: number, defaultVelocity = 100): DrumStepIn {
  if (!hit) return { step, velocity: defaultVelocity, microSteps: [sixth] };
  const on = hit.microSteps.includes(sixth);
  const next = on ? hit.microSteps.filter((k) => k !== sixth) : [...hit.microSteps, sixth].sort((a, b) => a - b);
  return next.length ? { step, velocity: hit.velocity, microSteps: next } : { step, velocity: 0 };
}

export interface HitRect { x0: number; x1: number; r0: number; r1: number }

/** The hits a marquee touches: any lit sixth inside the rectangle (x in steps from the start; r0–r1 drum rows, inclusive). */
export function hitsInRect(data: DrumData, order: readonly string[], r: HitRect): Set<string> {
  const out = new Set<string>();
  for (const [drum, hits] of data) {
    const row = order.indexOf(drum);
    if (row < r.r0 || row > r.r1) continue;
    for (const h of hits) for (const k of h.microSteps) {
      const x = h.step - 1 + (k - 1) / SIXTHS;
      if (x + 1 / SIXTHS > r.x0 && x < r.x1) { out.add(hitKey(drum, h.step)); break; }
    }
  }
  return out;
}

export function allHits(data: DrumData): Set<string> {
  return new Set([...data].flatMap(([drum, hits]) => hits.map((h) => hitKey(drum, h.step))));
}

export interface PaintCell { drum: string; step: number; sixth: number }

/**
 * The draw tool on drum lanes: the cells a drag passed over become hits (or, erasing, stop being hits).
 * `bySixth` paints single sixths (a hit gains or loses that sixth); otherwise whole steps. Only
 * steps that actually change are returned.
 */
export function paintHits(data: DrumData, cells: readonly PaintCell[], erase: boolean, bySixth: boolean, velocity = 100): DrumEdit[] {
  const groups = new Map<string, { drum: string; step: number; sixths: Set<number> }>();
  for (const c of cells) {
    const k = `${c.drum}:${c.step}`, g = groups.get(k) ?? { drum: c.drum, step: c.step, sixths: new Set<number>() };
    g.sixths.add(c.sixth); groups.set(k, g);
  }
  const out = new Map<string, DrumStepIn[]>();
  for (const g of groups.values()) {
    const have = data.get(g.drum)?.find((h) => h.step === g.step);
    let s: DrumStepIn | null = null;
    if (!erase) {
      if (!have) s = { step: g.step, velocity, microSteps: bySixth ? [...g.sixths].sort((a, b) => a - b) : [1] };
      else if (bySixth && [...g.sixths].some((k) => !have.microSteps.includes(k))) s = { step: g.step, velocity: have.velocity, microSteps: [...new Set([...have.microSteps, ...g.sixths])].sort((a, b) => a - b) };
    } else if (have) {
      if (!bySixth) s = { step: g.step, velocity: 0 };
      else {
        const left = have.microSteps.filter((k) => !g.sixths.has(k));
        if (left.length !== have.microSteps.length) s = left.length ? { step: g.step, velocity: have.velocity, microSteps: left } : { step: g.step, velocity: 0 };
      }
    }
    if (s) out.set(g.drum, [...(out.get(g.drum) ?? []), s]);
  }
  return [...out].map(([drum, steps]) => ({ drum, steps: steps.sort((a, b) => a.step - b.step) }));
}
