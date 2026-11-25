import { describe, expect, it } from "vitest";
import { MENU_VIEWS, type MenuCommand } from "../electron/api.ts";
import { GROUPS, SHORTCUTS, accelerator, formatKeys, matchesQuery } from "../electron/shortcuts.ts";
import { globalKey, type KeyContext, type KeyInfo } from "./globalKeys.ts";

const key = (k: string, mods: Partial<KeyInfo> = {}): KeyInfo => ({ key: k, meta: false, ctrl: false, alt: false, shift: false, repeat: false, ...mods });
const here = (c: Partial<KeyContext> = {}): KeyContext => ({ typing: false, interactive: false, modal: false, ...c });

describe("shortcut list", () => {
  it("every entry is in a listed group, and every group has entries", () => {
    for (const s of SHORTCUTS) expect(GROUPS, s.action).toContain(s.group);
    for (const g of GROUPS) expect(SHORTCUTS.some((s) => s.group === g), g).toBe(true);
  });

  it("gives each menu command that has a key an accelerator with a modifier, and none a bare key", () => {
    const commands: MenuCommand[] = ["new-project", "open", "save", "save-copy", "save-template", "export-midi", "export-als", "export-audio", "export-syx", "undo", "redo",
      "play", "toggle-keys", "toggle-follow", "record", "capture-pattern", "toggle-live", "push-live", "capture", "next-view", "prev-view", "show-shortcuts",
      ...MENU_VIEWS.map((_, i) => `view-${i + 1}` as MenuCommand)];
    for (const c of commands) expect(accelerator(c), c).toMatch(/\+/);
    // Bare keys the window handles itself must never become menu accelerators (M would stop typing an m).
    expect(accelerator("toggle-keys")).toBe("CmdOrCtrl+K");
    expect(accelerator("record")).toBe("CmdOrCtrl+Alt+R");
  });

  it("keeps the menu's accelerators as before the list existed", () => {
    expect(accelerator("play")).toBe("CmdOrCtrl+Return");
    expect(accelerator("redo")).toBe("Shift+CmdOrCtrl+Z");
    expect(accelerator("view-2")).toBe("CmdOrCtrl+2");
    expect(accelerator("prev-view")).toBe("Ctrl+Shift+Tab");
    expect(accelerator("capture")).toBe("Shift+CmdOrCtrl+R");
    expect(accelerator("push-live")).toBe("Alt+CmdOrCtrl+L");
  });

  it("uses no menu accelerator twice", () => {
    const seen = new Map<string, string>();
    for (const s of SHORTCUTS) {
      if (!s.command) continue;
      const a = accelerator(s.command)!;
      expect(seen.get(a), `${a} is on both ${seen.get(a)} and ${s.command}`).toBeUndefined();
      seen.set(a, s.command);
    }
  });

  it("does not list one key twice in the same place", () => {
    const seen = new Set<string>();
    for (const s of SHORTCUTS) {
      for (const k of s.keys) {
        if (s.where === "Keys on") continue; // the note keys are one family
        const id = `${s.group}|${s.where ?? ""}|${k}|${s.action}`;
        expect(seen.has(id), id).toBe(false);
        seen.add(id);
      }
    }
  });

  it("says what Live does wherever it differs", () => {
    for (const s of SHORTCUTS.filter((x) => x.live === "differs")) expect(s.note, s.action).toMatch(/Live/);
  });
});

describe("showing keys", () => {
  it("prints macOS glyphs in macOS order", () => {
    expect(formatKeys("Shift+CmdOrCtrl+Z", true)).toBe("⇧⌘Z");
    expect(formatKeys("CmdOrCtrl+Alt+E", true)).toBe("⌥⌘E");
    expect(formatKeys("Ctrl+Shift+Tab", true)).toBe("⌃⇧⇥");
    expect(formatKeys("CmdOrCtrl+Return", true)).toBe("⌘↩");
    expect(formatKeys("Alt+Arrows", true)).toBe("⌥←↑↓→");
    expect(formatKeys("Space", true)).toBe("Space");
  });

  it("prints Ctrl names elsewhere", () => {
    expect(formatKeys("Shift+CmdOrCtrl+Z", false)).toBe("Shift+Ctrl+Z");
    expect(formatKeys("Left", false)).toBe("←");
    expect(formatKeys("F9", false)).toBe("F9");
  });

  it("filters by action, group, key text and shown glyphs, all words required", () => {
    const undo = SHORTCUTS.find((s) => s.command === "undo")!;
    expect(matchesQuery(undo, "", true)).toBe(true);
    expect(matchesQuery(undo, "UNDO", true)).toBe(true);
    expect(matchesQuery(undo, "edit undo", true)).toBe(true);
    expect(matchesQuery(undo, "⌘z", true)).toBe(true);
    expect(matchesQuery(undo, "ctrl+z", false)).toBe(true);
    expect(matchesQuery(undo, "undo record", true)).toBe(false);
  });
});

describe("window-wide keys", () => {
  it("Space plays unless focus is on something that uses Space", () => {
    expect(globalKey(key(" "), here())).toBe("play");
    expect(globalKey(key(" "), here({ interactive: true }))).toBeNull();
    expect(globalKey(key(" "), here({ typing: true }))).toBeNull();
    expect(globalKey(key(" ", { repeat: true }), here())).toBeNull();
    expect(globalKey(key(" ", { meta: true }), here())).toBeNull();
  });

  it("M turns the keyboard player on and off, but never while typing", () => {
    expect(globalKey(key("m"), here())).toBe("toggle-keys");
    expect(globalKey(key("m"), here({ interactive: true }))).toBe("toggle-keys");
    expect(globalKey(key("m"), here({ typing: true }))).toBeNull();
    expect(globalKey(key("m", { meta: true }), here())).toBeNull();
  });

  it("F9 records, even in a field, with no modifier", () => {
    expect(globalKey(key("F9"), here({ typing: true }))).toBe("record");
    expect(globalKey(key("F9", { shift: true }), here())).toBeNull();
    expect(globalKey(key("F9", { repeat: true }), here())).toBeNull();
  });

  it("? opens the shortcuts outside text fields", () => {
    expect(globalKey(key("?", { shift: true }), here())).toBe("show-shortcuts");
    expect(globalKey(key("?", { shift: true }), here({ typing: true }))).toBeNull();
  });

  it("does nothing inside a dialog", () => {
    for (const k of [" ", "m", "?", "F9"]) expect(globalKey(key(k), here({ modal: true })), k).toBeNull();
  });
});
