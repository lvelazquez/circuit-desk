// Keys that work anywhere in the window, as in Ableton Live: Space plays and stops, M turns the
// computer keyboard player on and off, F9 records, ? shows the shortcuts. The decision is pure so it
// can be tested; useGlobalKeys.ts reads it from the DOM.

export type GlobalKey = "play" | "toggle-keys" | "record" | "show-shortcuts";

export interface KeyInfo { key: string; meta: boolean; ctrl: boolean; alt: boolean; shift: boolean; repeat: boolean }

export interface KeyContext {
  /** Focus is in a field where keys type text (or on any form control). */
  typing: boolean;
  /** Focus is on something that uses Space itself: a button, a pad, the piano roll, a tab. */
  interactive: boolean;
  /** Focus is inside a dialog. */
  modal: boolean;
}

/** What a key does anywhere in the window, or null when it is not one of these (or something else owns it). */
export function globalKey(e: KeyInfo, ctx: KeyContext): GlobalKey | null {
  if (ctx.modal) return null;
  const none = !e.meta && !e.ctrl && !e.alt;
  if (e.key === "F9" && none && !e.shift) return e.repeat ? null : "record";
  if (ctx.typing || !none) return null;
  if (e.key === "?") return "show-shortcuts";
  if (e.repeat) return null;
  if ((e.key === "m" || e.key === "M") && !e.shift) return "toggle-keys";
  if (e.key === " " && !e.shift && !ctx.interactive) return "play";
  return null;
}

/** Elements that act on Space themselves (or are where keys go to the grids): Space must not also play. */
export const INTERACTIVE = "button, a[href], input, select, textarea, summary, [role=button], [role=slider], [role=application], [role=tab], [role=radio], [role=checkbox], [contenteditable=true], [tabindex='0']";
