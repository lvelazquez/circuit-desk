// Every keyboard shortcut in Circuit Desk, in one place. The main process builds the menu's
// accelerators from the entries that carry a `command`; the window's Keyboard Shortcuts dialog lists
// all of them. The handlers themselves stay next to the controls they act on, so this list is
// checked against them in the smoke test rather than generated from them.
//
// Keys are written in Electron's accelerator notation: CmdOrCtrl (⌘ on a Mac), Ctrl, Alt (⌥), Shift,
// then the key. Several `keys` on one entry are alternatives. "Arrows" stands for the four arrow keys.
import type { MenuCommand } from "./api.ts";

export type ShortcutGroup =
  | "File" | "Edit" | "Transport" | "View" | "Computer keyboard" | "Panel pads" | "Piano roll" | "Drum lanes"
  | "Automation lane" | "Knobs and sliders" | "Lists and tabs" | "Dialogs";

/** How a key relates to Ableton Live's (on a Mac): the same key and meaning, or a different one for the same job. */
export type LiveMatch = "same" | "differs";

export interface Shortcut {
  group: ShortcutGroup;
  action: string;
  keys: readonly string[];
  /** The menu command the accelerator belongs to: the menu is built from these. */
  command?: MenuCommand;
  /** Where the key works, when it is not everywhere. */
  where?: string;
  live?: LiveMatch;
  /** What Live does instead, when `live` is "differs"; or a caveat. */
  note?: string;
}

export const GROUPS: readonly ShortcutGroup[] = [
  "File", "Edit", "Transport", "View", "Computer keyboard", "Panel pads", "Piano roll", "Drum lanes",
  "Automation lane", "Knobs and sliders", "Lists and tabs", "Dialogs",
];

export const SHORTCUTS: readonly Shortcut[] = [
  // ── File ──
  { group: "File", action: "New project from template…", keys: ["CmdOrCtrl+N"], command: "new-project", live: "same" },
  { group: "File", action: "Open project…", keys: ["CmdOrCtrl+O"], command: "open", live: "same" },
  { group: "File", action: "Save", keys: ["CmdOrCtrl+S"], command: "save", live: "same", note: "Overwrites a project in your copies folder; a card or other file is saved as a new copy instead." },
  { group: "File", action: "Save a copy", keys: ["Alt+CmdOrCtrl+S"], command: "save-copy" },
  { group: "File", action: "Save as template…", keys: ["Shift+CmdOrCtrl+S"], command: "save-template", live: "same", note: "Live: Save Live Set As." },
  { group: "File", action: "Export MIDI", keys: ["CmdOrCtrl+E"], command: "export-midi" },
  { group: "File", action: "Export Live set", keys: ["CmdOrCtrl+Shift+E"], command: "export-als" },
  { group: "File", action: "Export preview audio", keys: ["CmdOrCtrl+Alt+E"], command: "export-audio", live: "differs", note: "Live: ⇧⌘R, Export Audio/Video." },
  { group: "File", action: "Export synth patch as .syx", keys: ["CmdOrCtrl+Alt+P"], command: "export-syx" },

  // ── Edit ──
  { group: "Edit", action: "Undo", keys: ["CmdOrCtrl+Z"], command: "undo", live: "same", note: "In a text field it undoes the text." },
  { group: "Edit", action: "Redo", keys: ["Shift+CmdOrCtrl+Z"], command: "redo", live: "same" },
  { group: "Edit", action: "Cut, copy, paste, select all", keys: ["CmdOrCtrl+X", "CmdOrCtrl+C", "CmdOrCtrl+V", "CmdOrCtrl+A"], live: "same", where: "Text fields; the same keys act on notes, hits and patterns where those have focus (see their sections)" },

  // ── Transport ──
  { group: "Transport", action: "Play / stop", keys: ["Space"], live: "same", where: "When focus is not on a control or a grid (there Space presses or toggles)" },
  { group: "Transport", action: "Play / stop, from anywhere", keys: ["CmdOrCtrl+Return"], command: "play" },
  { group: "Transport", action: "Record (arm and take)", keys: ["F9", "CmdOrCtrl+Alt+R"], command: "record", live: "same", note: "F9 is Live's Arrangement Record." },
  { group: "Transport", action: "Capture to a new pattern", keys: ["CmdOrCtrl+Shift+C"], command: "capture-pattern" },
  { group: "Transport", action: "Follow playback", keys: ["CmdOrCtrl+L"], command: "toggle-follow", live: "differs", note: "Live: ⇧⌘F (⌘L is Loop there)." },
  { group: "Transport", action: "Live link on / off", keys: ["Shift+CmdOrCtrl+L"], command: "toggle-live" },
  { group: "Transport", action: "Push to Live", keys: ["Alt+CmdOrCtrl+L"], command: "push-live" },
  { group: "Transport", action: "Capture the last 10 seconds (sound report)", keys: ["Shift+CmdOrCtrl+R"], command: "capture" },

  // ── View ──
  { group: "View", action: "Circuit panel (moves focus to its pads)", keys: ["CmdOrCtrl+1"], command: "view-1", live: "differs", note: "Live: ⌘1–⌘4 are grid settings." },
  { group: "View", action: "Editor", keys: ["CmdOrCtrl+2"], command: "view-2" },
  { group: "View", action: "Scenes", keys: ["CmdOrCtrl+3"], command: "view-3" },
  { group: "View", action: "Sounds", keys: ["CmdOrCtrl+4"], command: "view-4" },
  { group: "View", action: "Mixer", keys: ["CmdOrCtrl+5"], command: "view-5" },
  { group: "View", action: "Pack", keys: ["CmdOrCtrl+6"], command: "view-6" },
  { group: "View", action: "Project", keys: ["CmdOrCtrl+7"], command: "view-7" },
  { group: "View", action: "Next view", keys: ["Ctrl+Tab"], command: "next-view" },
  { group: "View", action: "Previous view", keys: ["Ctrl+Shift+Tab"], command: "prev-view" },
  { group: "View", action: "Next / previous region (toolbar, library, panel, inspector, pane)", keys: ["F6", "Shift+F6"] },
  { group: "View", action: "Keyboard shortcuts", keys: ["?", "CmdOrCtrl+/"], command: "show-shortcuts", where: "? only outside text fields" },

  // ── Computer keyboard (Keys) ──
  { group: "Computer keyboard", action: "Keys on / off (play the current sound from the keyboard)", keys: ["M", "CmdOrCtrl+K"], command: "toggle-keys", live: "same", note: "M is Live's Computer MIDI Keyboard; ⌘K is Live's key-map mode." },
  { group: "Computer keyboard", action: "White keys from C: A S D F G H J K L ;", keys: ["A", "S", "D", "F", "G", "H", "J", "K", "L", ";"], where: "Keys on", live: "same" },
  { group: "Computer keyboard", action: "Black keys: W E, T Y U, O P", keys: ["W", "E", "T", "Y", "U", "O", "P"], where: "Keys on", live: "same" },
  { group: "Computer keyboard", action: "Octave down / up", keys: ["Z", "X"], where: "Keys on", live: "same" },
  { group: "Computer keyboard", action: "Velocity down / up", keys: ["C", "V"], where: "Keys on", live: "same" },
  { group: "Computer keyboard", action: "Keys off", keys: ["Escape"], where: "Keys on" },

  // ── Panel pads ──
  { group: "Panel pads", action: "Move between pads", keys: ["Arrows", "Home", "End"], where: "Circuit panel; Home and End go to the row's ends" },
  { group: "Panel pads", action: "Press a pad", keys: ["Enter", "Space"], where: "Circuit panel" },
  { group: "Panel pads", action: "Press a pattern pad with Shift (chain up to it, or the first step on Pattern Settings)", keys: ["Shift+Enter", "Shift+Space"], where: "Circuit panel" },
  { group: "Panel pads", action: "Pad page: Note, Velocity, Gate, Probability", keys: ["N", "V", "G", "P"], where: "Circuit panel (not in a field; Gate has no drum page)" },
  { group: "Panel pads", action: "Clear a step / pattern", keys: ["Delete", "Backspace"], where: "A step pad on Note, a pattern pad on Patterns" },
  { group: "Panel pads", action: "Copy, paste, duplicate a pattern", keys: ["CmdOrCtrl+C", "CmdOrCtrl+V", "CmdOrCtrl+D"], where: "A pattern pad", live: "same" },
  { group: "Panel pads", action: "Cancel Clear or Duplicate", keys: ["Escape"], where: "Circuit panel" },

  // ── Piano roll ──
  { group: "Piano roll", action: "Move the cursor (Shift+Up or Down: an octave)", keys: ["Arrows"], where: "Piano roll", note: "Live: ↑↓ transpose the selected notes; here Alt+arrows does that." },
  { group: "Piano roll", action: "Extend the selection over the notes passed", keys: ["Shift+Left", "Shift+Right"], where: "Piano roll", live: "same" },
  { group: "Piano roll", action: "Add or remove the note at the cursor", keys: ["Enter", "Space"], where: "Piano roll" },
  { group: "Piano roll", action: "Move the selection (a step sideways, a semitone up or down; Shift: an octave)", keys: ["Alt+Arrows"], where: "Piano roll" },
  { group: "Piano roll", action: "Shorter / longer (Shift: by a step)", keys: ["[", "]"], where: "Piano roll" },
  { group: "Piano roll", action: "Softer / louder", keys: ["-", "="], where: "Piano roll" },
  { group: "Piano roll", action: "Nudge earlier / later by a sixth of a step", keys: [",", "."], where: "Piano roll" },
  { group: "Piano roll", action: "Select all", keys: ["CmdOrCtrl+A"], where: "Piano roll", live: "same" },
  { group: "Piano roll", action: "Cut, copy, paste at the cursor", keys: ["CmdOrCtrl+X", "CmdOrCtrl+C", "CmdOrCtrl+V"], where: "Piano roll", live: "same" },
  { group: "Piano roll", action: "Duplicate", keys: ["CmdOrCtrl+D"], where: "Piano roll", live: "same" },
  { group: "Piano roll", action: "Quantize to the step", keys: ["CmdOrCtrl+U"], where: "Piano roll", live: "same" },
  { group: "Piano roll", action: "Delete", keys: ["Delete", "Backspace"], where: "Piano roll", live: "same" },
  { group: "Piano roll", action: "Clear the selection", keys: ["Escape"], where: "Piano roll" },
  { group: "Piano roll", action: "Select tool / draw tool", keys: ["B"], where: "Anywhere in the Editor, outside fields", live: "same" },
  { group: "Piano roll", action: "Mouse: add to the selection", keys: ["Shift+Click", "CmdOrCtrl+Click"], where: "Piano roll, drum lanes", live: "same" },
  { group: "Piano roll", action: "Mouse: copy while dragging", keys: ["Alt+Drag"], where: "Piano roll, drum lanes", live: "same", note: "Live: ⌥-drag on a Mac." },
  { group: "Piano roll", action: "Mouse: bypass the snap", keys: ["CmdOrCtrl+Drag"], where: "Draw tool, moving and resizing", live: "same" },

  // ── Drum lanes ──
  { group: "Drum lanes", action: "Move the cursor (Shift: also select what it passes)", keys: ["Arrows"], where: "Drum lanes" },
  { group: "Drum lanes", action: "Add or remove the hit", keys: ["Enter", "Space"], where: "Drum lanes" },
  { group: "Drum lanes", action: "Switch micro-step 1–6 of the step", keys: ["1", "2", "3", "4", "5", "6"], where: "Drum lanes" },
  { group: "Drum lanes", action: "Move the selection (a step sideways; Shift: a sixth; up or down: another drum)", keys: ["Alt+Arrows"], where: "Drum lanes" },
  { group: "Drum lanes", action: "Softer / louder", keys: ["-", "="], where: "Drum lanes" },
  { group: "Drum lanes", action: "Select all; copy, cut, paste; duplicate", keys: ["CmdOrCtrl+A", "CmdOrCtrl+C", "CmdOrCtrl+X", "CmdOrCtrl+V", "CmdOrCtrl+D"], where: "Drum lanes", live: "same" },
  { group: "Drum lanes", action: "Delete", keys: ["Delete", "Backspace"], where: "Drum lanes", live: "same" },
  { group: "Drum lanes", action: "Clear the selection", keys: ["Escape"], where: "Drum lanes" },

  // ── Automation lane ──
  { group: "Automation lane", action: "Previous / next point (Shift or ⌘: a step)", keys: ["Left", "Right"], where: "Automation lane" },
  { group: "Automation lane", action: "First / last point", keys: ["Home", "End"], where: "Automation lane" },
  { group: "Automation lane", action: "Value up / down (Shift: by 10)", keys: ["Up", "Down"], where: "Automation lane" },
  { group: "Automation lane", action: "Fill the step with the value", keys: ["Enter"], where: "Automation lane" },
  { group: "Automation lane", action: "Remove the point (Shift: clear the step)", keys: ["Delete", "Backspace"], where: "Automation lane", live: "same" },

  // ── Knobs and sliders ──
  { group: "Knobs and sliders", action: "Value up / down by 1 (Shift: by 10)", keys: ["Up", "Right", "Down", "Left"], where: "A knob" },
  { group: "Knobs and sliders", action: "Value up / down by 10", keys: ["PageUp", "PageDown"], where: "A knob" },
  { group: "Knobs and sliders", action: "Minimum / maximum", keys: ["Home", "End"], where: "A knob" },

  // ── Lists and tabs ──
  { group: "Lists and tabs", action: "Move between tabs, tracks and radio buttons (wraps round)", keys: ["Left", "Right", "Home", "End"], where: "View tabs, track buttons, scenes grid (Up and Down too)" },
  { group: "Lists and tabs", action: "Next / previous control", keys: ["Tab", "Shift+Tab"], where: "Everywhere; never captured by the app" },

  // ── Dialogs ──
  { group: "Dialogs", action: "Close the dialog or the tooltip", keys: ["Escape"], where: "Dialogs; a shown tooltip" },
];

/**
 * Electron accelerator for a menu command: the first of its keys that has a modifier (so a bare key
 * such as M or F9, which the window handles itself, never becomes a menu accelerator). Undefined when
 * the command has none.
 */
export function accelerator(command: MenuCommand): string | undefined {
  return SHORTCUTS.find((s) => s.command === command)?.keys.find((k) => k.includes("+"));
}

const MAC_MODS: Record<string, string> = { CmdOrCtrl: "⌘", Cmd: "⌘", Ctrl: "⌃", Alt: "⌥", Shift: "⇧" };
const MAC_KEYS: Record<string, string> = { Return: "↩", Enter: "↩", Delete: "⌦", Backspace: "⌫", Escape: "⎋", Tab: "⇥", Left: "←", Right: "→", Up: "↑", Down: "↓", Arrows: "←↑↓→", Space: "Space" };
const OTHER_MODS: Record<string, string> = { CmdOrCtrl: "Ctrl", Cmd: "Cmd", Ctrl: "Ctrl", Alt: "Alt", Shift: "Shift" };
const ARROWS: Record<string, string> = { Left: "←", Right: "→", Up: "↑", Down: "↓", Arrows: "←↑↓→" };

/** Order modifiers as macOS prints them: ⌃ ⌥ ⇧ ⌘. */
const MAC_ORDER = ["Ctrl", "Alt", "Shift", "CmdOrCtrl", "Cmd"];

/** The key split into its parts, e.g. "Shift+CmdOrCtrl+Z" → ["Shift", "CmdOrCtrl", "Z"]. No key here is "+" itself. */
const parts = (keys: string): string[] => keys.split("+");

/** What to show for one accelerator: "⇧⌘Z" on a Mac, "Ctrl+Shift+Z" elsewhere. */
export function formatKeys(keys: string, mac: boolean): string {
  const all = parts(keys), key = all[all.length - 1]!, mods = all.slice(0, -1);
  const shownKey = mac ? (MAC_KEYS[key] ?? key) : (ARROWS[key] ?? key);
  if (mac) return mods.sort((a, b) => MAC_ORDER.indexOf(a) - MAC_ORDER.indexOf(b)).map((m) => MAC_MODS[m] ?? m).join("") + shownKey;
  return [...mods.map((m) => OTHER_MODS[m] ?? m), shownKey].join("+");
}

/** Whether `query` (case-insensitive, any word) matches the shortcut's text or any of its keys as shown. */
export function matchesQuery(s: Shortcut, query: string, mac: boolean): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [s.group, s.action, s.where ?? "", s.note ?? "", ...s.keys, ...s.keys.map((k) => formatKeys(k, mac))].join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}
