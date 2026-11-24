// What the Editor has copied: one clip of notes and one of drum hits, kept in the window (not the system
// clipboard) so they survive switching track or pattern, and paste into any pattern of the same kind.
import type { HitClip, NoteClip } from "./selection.ts";

let notes: NoteClip | null = null;
let hits: HitClip | null = null;

export const getNoteClip = (): NoteClip | null => notes;
export const setNoteClip = (c: NoteClip | null): void => { notes = c; };
export const getHitClip = (): HitClip | null => hits;
export const setHitClip = (c: HitClip | null): void => { hits = c; };
