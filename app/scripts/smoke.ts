// Smoke test in the real Electron app, on a synthetic project in a temporary folder:
// keyboard editing in the Circuit view, undo/redo through the app menu, a saved copy on disk,
// the piano roll and drum grid, accessible names, and reduced motion, and File › Write to Card… on a
// fake card (a folder shaped like /Volumes/<card>/Tracks in the temporary home; never /Volumes), and
// importing a sample into a local copy of the pack.
// `npm run app:smoke`.
import { app, BrowserWindow, dialog, Menu, type MenuItem } from "electron";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SocketClient } from "@circuit-desk/core-service";
import { encodeWav } from "@circuit-desk/engine";
import { DLANE0, LANE0, drumPatternOffset, notePatternOffset, openProject, readNotePattern, writeProjectOwnSynthBlocks } from "@circuit-desk/ncs";
import { blankProject } from "../../packages/ncs/src/testing.ts";
import { GROUPS, SHORTCUTS } from "../electron/shortcuts.ts";
import { readSmf } from "../../packages/export/src/smf-read.ts";
import { PATCH_SIZE, initOwnPatchBytes, initPatchBytes, sealOwnPatch } from "@circuit-desk/patch";

const home = mkdtempSync(path.join(tmpdir(), "circuit-desk-smoke-"));
const file = path.join(home, "Card copy", "Tracks", "01_Smoke", "Sessions", "01_Smoke.ncs");
mkdirSync(path.dirname(file), { recursive: true });
const start = blankProject("Smoke");
// Synth 1 pattern 1, lane 1 (macro 1): a ramp over steps 1–4, so the editor has automation to show.
for (let k = 0; k < 24; k++) start[notePatternOffset(0, 0) + LANE0 + k] = k * 5;
// Drum 1 pattern 1, lane 8 (pan): hard left from step 1, so playing to a Circuit sends CC 77 on channel 10.
start[drumPatternOffset(0, 0) + DLANE0 + 192 * 7] = 0;
// MIDI 1 carries a CIRCUIT-HACKS own synth: a granular record with its pitch at +12, named "Smoke Grain".
{
  const pad = initOwnPatchBytes();
  pad[4] = 0b1011; pad[22] = 12; sealOwnPatch(pad);
  pad.set([..."Smoke Grain"].map((c) => c.charCodeAt(0)), 44); pad.fill(32, 44 + 11, 60);
  writeProjectOwnSynthBlocks(start, 0, pad);
}
writeFileSync(file, start);
// The pack's sample 0: a 60 ms 200 Hz burst, so the rendered preview can be checked for it.
mkdirSync(path.join(path.dirname(path.dirname(file)), "PCM"));
const burst = new Float32Array(2880).map((_, i) => 0.8 * Math.sin((2 * Math.PI * 200 * i) / 48_000));
writeFileSync(path.join(path.dirname(path.dirname(file)), "PCM", "00_Burst.wav"), encodeWav([burst], 48_000));
// A patch bank: slot 1 is the guide's default patch as a Bass, with a CIRCUIT-HACKS own-synth record
// in its padding; slot 2 is the default patch with the stock 0xFF filler.
mkdirSync(path.join(path.dirname(path.dirname(file)), "Patches"));
{
  const bank = new Uint8Array(512 + PATCH_SIZE).fill(0xff);
  const bass = initPatchBytes(); bass[16] = 2;
  bank.set(bass, 0);
  bank.set([0x43, 0x54, 0x4d, 0x31], PATCH_SIZE);
  bank.set(initPatchBytes(), 512);
  writeFileSync(path.join(path.dirname(path.dirname(file)), "Patches", "00_PATCHBANK.cpb"), bank);
}
// A fake SD card: <home>/Volumes/SMOKECARD/Tracks/01_Card Pack, with a project in slot 05.
const fakeVolumes = path.join(home, "Volumes");
const cardPack = path.join(fakeVolumes, "SMOKECARD", "Tracks", "01_Card Pack");
mkdirSync(path.join(cardPack, "Sessions"), { recursive: true });
mkdirSync(path.join(cardPack, "PCM"));
const oldOnCard = blankProject("Old");
writeFileSync(path.join(cardPack, "Sessions", "05_Old.ncs"), oldOnCard);
process.env["CIRCUIT_DESK_VOLUMES"] = fakeVolumes;
process.env["CIRCUIT_DESK_HOME"] = home;
process.env["CIRCUIT_DESK_USER_DATA"] = path.join(home, "app-data");
process.env["CIRCUIT_DESK_OPEN"] = file;
// The Live link must never reach a real Live from the smoke test: port 1 refuses at once.
process.env["CIRCUIT_DESK_LIVE_URL"] = "http://127.0.0.1:1/mcp";
// The smoke window is often behind other windows. Chromium stops painting (and requestAnimationFrame,
// which draws the playhead) for occluded or background windows, so checks failed at random.
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-background-timer-throttling");
const mainEntry: string = "../electron/main.ts";
void import(mainEntry);

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: string[] = [];
let failed = false;
const check = (name: string, ok: boolean, detail = ""): void => { results.push(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); if (!ok) failed = true; };

async function run(): Promise<void> {
  let win: BrowserWindow | undefined;
  for (let i = 0; i < 80 && !win; i++) { win = BrowserWindow.getAllWindows()[0]; await wait(100); }
  if (!win) throw new Error("no window");
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  if (wc.isLoading()) await new Promise<void>((r) => wc.once("did-finish-load", () => r()));
  const js = <T>(code: string) => (wc.executeJavaScript(code) as Promise<T>).catch((e: unknown) => { throw new Error(`${(e as Error).message} in: ${code.slice(0, 120)}`); });
  const until = async (code: string, ms = 3000): Promise<boolean> => { for (let t = 0; t < ms; t += 100) { if (await js<boolean>(code)) return true; await wait(100); } return false; };
  const key = async (keyCode: string, modifiers: ("shift" | "alt" | "meta")[] = []): Promise<void> => {
    wc.sendInputEvent({ type: "keyDown", keyCode, modifiers });
    if (keyCode.length === 1 || keyCode === "Space") wc.sendInputEvent({ type: "char", keyCode: keyCode === "Space" ? " " : keyCode, modifiers });
    wc.sendInputEvent({ type: "keyUp", keyCode, modifiers });
    await wait(250);
  };
  const menuClick = (label: string): void => {
    const find = (items: MenuItem[]): MenuItem | undefined => items.map((i) => (i.label === label ? i : i.submenu ? find(i.submenu.items) : undefined)).find(Boolean);
    const item = find(Menu.getApplicationMenu()?.items ?? []);
    if (!item) throw new Error(`no menu item ${label}`);
    item.click();
  };
  const step1 = `document.querySelector('[aria-label^="Step 1:"]')`;
  const playbackBtn = `[...document.querySelectorAll('button')].find(b => b.textContent === 'Playback ▾')`;
  const openPlayback = async (): Promise<void> => {
    await js(`(() => { const b = ${playbackBtn}; if (b.getAttribute('aria-expanded') !== 'true') b.click(); })()`);
    await until(`!!document.getElementById('midi-out')`);
  };

  // A fake MIDI output and input, installed before the page loads, so playback and recording are
  // checked without opening real ports. window.__play(bytes) plays a message on the input now.
  wc.debugger.attach();
  await wc.debugger.sendCommand("Page.enable");
  await wc.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__sent = [];
    const out = { id: "fake", name: "Smoke output", send: (bytes, at) => window.__sent.push({ bytes: [...bytes], at }) };
    const input = { id: "fake-in", name: "Smoke input", onmidimessage: null };
    window.__play = (bytes) => input.onmidimessage?.({ data: new Uint8Array(bytes), timeStamp: performance.now() });
    navigator.requestMIDIAccess = async () => ({ outputs: new Map([["fake", out]]), inputs: new Map([["fake-in", input]]), onstatechange: null, sysexEnabled: false });` });
  wc.reload();
  await new Promise<void>((r) => wc.once("did-finish-load", () => r()));

  check("project opens in the Circuit view", await until(`document.querySelectorAll('.grid .pad').length === 32`), `${await js<number>(`document.querySelectorAll('.grid .pad').length`)} pads`);
  check("8 track buttons", (await js<number>(`document.querySelectorAll('[role=radiogroup][aria-label=Track] [role=radio]').length`)) === 8);

  await js(`${step1}.focus()`);
  await key("Space");
  check("Space on step 1 puts the current note there", await until(`${step1}.getAttribute('aria-pressed') === 'true'`), await js<string>(`${step1}.getAttribute('aria-label')`));
  // The held key is solid in the track colour, even when it is also the root or a used pitch.
  const heldCode = `(() => { const k = document.querySelector('.pad.key[aria-pressed=true]'); if (!k) return null;
    const probe = document.createElement('div'); probe.style.background = 'var(--track)'; k.appendChild(probe); const track = getComputedStyle(probe).backgroundColor; probe.remove();
    return { bg: getComputedStyle(k).backgroundColor, track }; })()`;
  // The background eases in (Fast), so wait for it to settle.
  const heldSolid = await until(`(() => { const h = ${heldCode}; return !!h && h.bg === h.track; })()`, 1000);
  check("the held key is solid in the track colour", heldSolid, JSON.stringify(await js(heldCode)));
  await key("Right");
  check("arrow key moves focus to step 2", (await js<string>(`document.activeElement.getAttribute('aria-label')`)).startsWith("Step 2:"));
  // The project name stays readable in the toolbar (it once shrank to one letter).
  const nameWidth = await js<number>(`document.querySelector('.project-name').getBoundingClientRect().width`);
  check("the project name is readable in the toolbar", nameWidth >= 120, `${Math.round(nameWidth)} px: ${await js<string>(`document.querySelector('.project-name').textContent`)}`);

  // One-row header at the default 1360 px window.
  const header = await js<{ h: number; rows: number }>(`(() => { const t = document.querySelector('.toolbar'); const tops = new Set([...t.children].filter(c => c.offsetParent && !c.classList.contains('skip-link') && !c.classList.contains('visually-hidden')).map(c => { const r = c.getBoundingClientRect(); return Math.round((r.top + r.height / 2) / 8); })); return { h: Math.round(t.getBoundingClientRect().height), rows: tops.size }; })()`);
  check("the header is one row at 1360 px", header.rows === 1, JSON.stringify(header));

  menuClick("Undo");
  check("Edit › Undo removes it", await until(`${step1}.getAttribute('aria-pressed') === 'false'`));
  menuClick("Redo");
  check("Edit › Redo puts it back", await until(`${step1}.getAttribute('aria-pressed') === 'true'`));

  menuClick("Save a Copy");
  await until(`document.querySelector('[role=status]').textContent.startsWith('Saved a copy')`);
  check("a saved file is named in the status line, with Reveal", await until(`!document.querySelector('[role=status]').textContent.includes('/') && [...document.querySelectorAll('.statusbar button')].some(b => b.textContent === 'Reveal')`),
    await js<string>(`document.querySelector('[role=status]').textContent`));
  const copies = path.join(home, "Copies");
  const saved = readdirSync(copies).filter((f) => f.endsWith(".ncs"));
  const copy = saved[0] ? openProject(new Uint8Array(readFileSync(path.join(copies, saved[0])))) : null;
  check("Save a copy writes the edit to a new file", !!copy && readNotePattern(copy, 0, 0).steps[0]!.units[0]!.on && readNotePattern(copy, 0, 0).steps[0]!.units[0]!.note === 60, saved.join(", "));
  check("the original is untouched", readFileSync(file).equals(Buffer.from(start)));

  // Pad pages: Velocity, Gate and Probability show the selected step's value as a bar of pads, and
  // a level pad is one undoable edit. N, V, G and P switch page from the keyboard.
  const hwBtn = (name: string): string => `[...document.querySelectorAll('.hw-btn')].find(b => b.querySelector('.hw-label')?.textContent === '${name}')`;
  const lit = (): Promise<number> => js<number>(`document.querySelectorAll('.grid .pad.level[data-on=true]').length`);
  const status = (): Promise<string> => js<string>(`document.querySelector('[role=status]').textContent`);
  await js(`${hwBtn("Velocity")}.click()`);
  await until(`document.querySelectorAll('.grid .pad.level').length === 16`);
  await js(`document.querySelector('.grid [aria-label^="Step 1"]').click()`);
  check("Velocity: the selected step's velocity is a bar of pads", await until(`document.querySelectorAll('.grid .pad.level[data-on=true]').length > 0 && document.querySelector('.grid .pad.level[aria-pressed=true]') === [...document.querySelectorAll('.grid .pad.level[data-on=true]')].at(-1)`),
    `${await lit()} lit`);
  await js(`document.querySelector('.grid .pad.level[aria-label="Velocity 32"]').focus()`);
  await key("Enter");
  check("Enter on a velocity pad sets the step's velocity (one edit), and the bar follows", await until(`document.querySelector('[role=status]').textContent === 'Edited: step 1 velocity 32' && document.querySelectorAll('.grid .pad.level[data-on=true]').length === 4`),
    `${await status()}, ${await lit()} lit`);
  menuClick("Undo");
  await until(`document.querySelectorAll('.grid .pad.level[data-on=true]').length !== 4`);
  await key("G");
  check("G on the pads shows Gate, with the step's length as a bar", await until(`${hwBtn("Gate")}.getAttribute('aria-pressed') === 'true' && document.querySelectorAll('.grid .pad.level[data-on=true]').length === 1`),
    `${await lit()} lit`);
  await js(`document.querySelector('.grid .pad.level[aria-label="Gate 3 steps"]').click()`);
  check("a gate pad sets the step's length", await until(`document.querySelector('[role=status]').textContent === 'Edited: step 1 gate 3 steps' && document.querySelectorAll('.grid .pad.level[data-on=true]').length === 3`), await status());
  menuClick("Undo");
  await js(`document.querySelector('.grid .pad.level').focus()`);
  await key("P");
  const probPads = await until(`[...document.querySelectorAll('.grid .pad.level')].filter(b => !b.dataset.unused).length === 8 && document.querySelectorAll('.grid .pad.level[data-unused=true]').length === 8`);
  check("P shows Probability: 8 levels on the third row, the fourth unused, an always step fully lit",
    probPads && await until(`document.querySelectorAll('.grid .pad.level[data-on=true]').length === 8`) && (await js<string>(`document.querySelector('.grid .pad.level[aria-pressed=true]')?.getAttribute('aria-label') ?? ''`)) === "Probability 100 % (always)",
    `${await lit()} lit, pressed: ${await js<string>(`document.querySelector('.grid .pad.level[aria-pressed=true]')?.getAttribute('aria-label') ?? 'none'`)}`);
  await js(`document.querySelector('.grid .pad.level[aria-label="Probability 50 %"]').focus()`);
  await key("Space");
  check("Space on a probability pad sets the step's chance (stored 3 = 4/8)", await until(`document.querySelector('[role=status]').textContent === 'Edited: step 1 probability 50 %' && document.querySelectorAll('.grid .pad.level[data-on=true]').length === 4`), await status());
  menuClick("Undo");
  check("Undo puts the step back to always", await until(`document.querySelectorAll('.grid .pad.level[data-on=true]').length === 8`));
  await key("N");
  await js(`${hwBtn("Pattern Settings")}.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))`);
  check("Shift + Pattern Settings shows Probability", await until(`document.querySelectorAll('.grid .pad.level[data-unused=true]').length === 8 && ${hwBtn("Pattern Settings")}.getAttribute('aria-pressed') === 'true'`));
  writeFileSync(path.join(home, "probability-page.png"), (await wc.capturePage()).toPNG());
  await js(`${hwBtn("Note")}.click()`);
  await until(`document.querySelectorAll('.grid .pad.key').length === 16`);

  // Pattern operations: Duplicate into the next empty pattern; in Patterns view Clear or Duplicate,
  // then pads; on a pattern pad Delete, ⌘C and ⌘V. Each is one undoable edit.
  const patPad = (t: string, n: number): string => `document.querySelector('.pattern-pad[aria-label^="${t} pattern ${n},"]')`;
  const patLabel = (t: string, n: number): Promise<string> => js<string>(`${patPad(t, n)}?.getAttribute('aria-label') ?? 'none'`);
  await js(`${hwBtn("Duplicate")}.click()`);
  check("Duplicate copies the pattern into the next empty one", await until(`document.querySelector('[role=status]').textContent === 'Edited: duplicated Synth 1 pattern 1 into pattern 2'`), await status());
  await js(`${hwBtn("Patterns")}.click()`);
  check("the duplicate has the notes", await until(`${patPad("Synth 1", 2)}?.getAttribute('aria-label').startsWith('Synth 1 pattern 2, has notes')`), await patLabel("Synth 1", 2));
  await js(`${hwBtn("Clear")}.click()`);
  const clearArmed = await until(`${hwBtn("Clear")}.getAttribute('aria-pressed') === 'true' && ${patPad("Synth 1", 2)}.getAttribute('aria-label').endsWith('press to clear it')`);
  await js(`${patPad("Synth 1", 2)}.click()`);
  check("Clear, then a pattern pad, clears that pattern", clearArmed && await until(`document.querySelector('[role=status]').textContent === 'Edited: cleared Synth 1 pattern 2' && ${patPad("Synth 1", 2)}.getAttribute('aria-label').startsWith('Synth 1 pattern 2, empty') && ${hwBtn("Clear")}.getAttribute('aria-pressed') === 'false'`),
    `${await status()} | ${await patLabel("Synth 1", 2)}`);
  await js(`${hwBtn("Duplicate")}.click()`);
  await js(`${patPad("Synth 1", 1)}.click()`);
  const sourceShown = await until(`${patPad("Synth 1", 1)}.dataset.source === 'true' && ${patPad("Drum 1", 3)}.getAttribute('aria-disabled') === 'true' && ${patPad("Synth 2", 3)}.getAttribute('aria-label').endsWith('press to paste here')`);
  await js(`${patPad("Drum 1", 3)}.click()`);
  await wait(200);
  const drumRefused = (await patLabel("Drum 1", 3)).includes("cannot take");
  await js(`${patPad("Synth 2", 3)}.click()`);
  check("Duplicate, a pattern, then another of the same kind copies it; other kinds are refused", sourceShown && drumRefused && await until(`document.querySelector('[role=status]').textContent === 'Edited: copied Synth 1 pattern 1 to Synth 2 pattern 3' && ${patPad("Synth 2", 3)}.getAttribute('aria-label').startsWith('Synth 2 pattern 3, has notes')`),
    `${await status()} | source shown ${sourceShown}, drum refused ${drumRefused}`);
  const opsLink = await SocketClient.connect(path.join(home, ".circuit-desk.sock"));
  const copiedLanes = await opsLink?.call("getAutomation", ["p1", "Synth 2", 3]) as { lanes: { lane: number }[] } | undefined;
  check("the copy carries the automation lanes", copiedLanes?.lanes.map((l) => l.lane).join() === "1", JSON.stringify(copiedLanes?.lanes.map((l) => l.lane)));
  await js(`${patPad("Synth 1", 1)}.focus()`);
  await key("C", ["meta"]);
  check("⌘C on a pattern pad marks it copied", await until(`${patPad("Synth 1", 1)}.getAttribute('aria-label').includes('copied') && ${patPad("Synth 1", 1)}.dataset.source === 'true'`), await patLabel("Synth 1", 1));
  await key("Right");
  await key("Down"); await key("Down"); await key("Down");
  await key("V", ["meta"]);
  check("⌘V pastes it over the focused pattern", await until(`document.querySelector('[role=status]').textContent === 'Edited: copied Synth 1 pattern 1 to Synth 2 pattern 4'`), await status());
  await key("Delete");
  check("Delete clears the focused pattern", await until(`document.querySelector('[role=status]').textContent === 'Edited: cleared Synth 2 pattern 4' && ${patPad("Synth 2", 4)}.getAttribute('aria-label').startsWith('Synth 2 pattern 4, empty')`), await status());
  await js(`${hwBtn("Duplicate")}.click()`);
  await js(`${patPad("Synth 2", 4)}.focus()`);
  await key("Escape");
  check("Escape cancels an armed Duplicate", await until(`${hwBtn("Duplicate")}.getAttribute('aria-pressed') === 'false' && !${patPad("Synth 2", 4)}.getAttribute('aria-label').includes('press to')`));
  for (let i = 0; i < 5; i++) { menuClick("Undo"); await wait(150); }
  check("Undo takes back each pattern operation", await until(`${patPad("Synth 1", 2)}.getAttribute('aria-label').startsWith('Synth 1 pattern 2, empty') && ${patPad("Synth 2", 3)}.getAttribute('aria-label').startsWith('Synth 2 pattern 3, empty') && ${patPad("Synth 1", 1)}.getAttribute('aria-label').startsWith('Synth 1 pattern 1, has notes')`),
    `${await patLabel("Synth 1", 2)} | ${await patLabel("Synth 2", 3)}`);
  opsLink?.close();
  writeFileSync(path.join(home, "pattern-ops.png"), (await wc.capturePage()).toPNG());
  await js(`${hwBtn("Note")}.click()`);
  await until(`document.querySelectorAll('.grid .pad.key').length === 16`);

  await js(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Editor').click()`);
  check("Editor view shows the piano roll", await until(`!!document.querySelector('.roll')`));
  check("automation lanes show under the piano roll", await until(`!!document.querySelector('.lane-points[aria-label^="Lane 1, Macro 1: 24 points, values 0–115"]')`),
    await js<string>(`document.querySelector('.lane-points')?.getAttribute('aria-label') ?? 'none'`));
  await openPlayback();
  check("the player can target a Circuit, custom channels or the Live play-along set", (await js<string>(`[...document.getElementById('play-target').options].map(o => o.value).join()`)) === "circuit,custom,live");
  await js(`${playbackBtn}.click()`);
  const before = await js<number>(`document.querySelectorAll('.roll-note').length`);
  await js(`document.querySelector('.roll').focus()`);
  await key("Up"); await key("Up"); await key("Enter");
  check("Enter in the piano roll adds a note at the cursor", await until(`document.querySelectorAll('.roll-note').length === ${before + 1}`), `${before} → ${await js<number>(`document.querySelectorAll('.roll-note').length`)}`);
  await key("]", ["shift"]);
  const width = await js<string>(`getComputedStyle(document.querySelector('.roll-note[data-selected=true]')).getPropertyValue('--w')`);
  check("Shift+] makes the note a step longer", width.trim() === "2", `--w ${width}`);

  // Mouse: drag the selected note two steps right, then drag its end one step longer.
  // After an edit the pattern reloads and the selected note is briefly re-rendered: wait for it.
  const rect = async (): Promise<{ x: number; y: number; w: number; h: number }> => (await until(`!!document.querySelector('.roll-note[data-selected=true]')`), js(`(() => { const r = document.querySelector('.roll-note[data-selected=true]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`));
  const stepPx = await js<number>(`parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--size-roll-step'))`);
  const mouse = async (type: "mouseDown" | "mouseMove" | "mouseUp", x: number, y: number): Promise<void> => { wc.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: "left", clickCount: 1 }); await wait(60); };
  let r0 = await rect();
  const grab = r0.x + r0.w / 2; // the middle of the note: its first few pixels trim it, its last few resize it
  await mouse("mouseDown", grab, r0.y + r0.h / 2); await mouse("mouseMove", grab + stepPx, r0.y + r0.h / 2); await mouse("mouseMove", grab + 2 * stepPx, r0.y + r0.h / 2); await mouse("mouseUp", grab + 2 * stepPx, r0.y + r0.h / 2);
  await wait(300);
  const r1 = await rect();
  check("dragging a note moves it two steps", Math.abs(r1.x - r0.x - 2 * stepPx) < 2, `${r0.x} → ${r1.x}`);
  r0 = r1;
  const end = r0.x + r0.w - 2;
  await mouse("mouseDown", end, r0.y + r0.h / 2); await mouse("mouseMove", end + stepPx, r0.y + r0.h / 2); await mouse("mouseUp", end + stepPx, r0.y + r0.h / 2);
  await wait(300);
  const r2 = await rect();
  check("dragging a note's end makes it longer", r2.w - r0.w > stepPx * 0.8, `${r0.w} → ${r2.w}`);

  // Group editing: Cmd+D duplicates the selection, a box drawn over the whole roll selects every note, Escape clears, one Undo removes the copy.
  await js(`document.querySelector('.roll').focus()`);
  const rollNotes = `document.querySelectorAll('.roll-note:not([data-ghost])').length`;
  const notesN = await js<number>(rollNotes);
  await key("d", ["meta"]);
  check("Cmd+D duplicates the selected note after itself", await until(`${rollNotes} === ${notesN + 1}`), `${notesN} → ${await js<number>(rollNotes)}`);
  const rv = await js<{ x: number; y: number; w: number; h: number }>(`(() => { const b = document.querySelector('.roll').getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; })()`);
  await mouse("mouseDown", rv.x + 70, rv.y + 3); await mouse("mouseMove", rv.x + rv.w * 0.6, rv.y + rv.h * 0.5); await mouse("mouseMove", rv.x + rv.w - 24, rv.y + rv.h - 24); await mouse("mouseUp", rv.x + rv.w - 24, rv.y + rv.h - 24);
  check("a box drawn over the roll selects every note in it", await until(`document.querySelectorAll('.roll-note[data-selected=true]').length === ${notesN + 1}`), `${await js<number>(`document.querySelectorAll('.roll-note[data-selected=true]').length`)} of ${notesN + 1}`);
  check("the velocity stems show the selection", await js<boolean>(`document.querySelectorAll('.vel-stem[data-selected=true]').length === ${notesN + 1}`));
  await js(`document.querySelector('.roll').focus()`);
  await key("Escape");
  check("Escape clears the selection", await until(`document.querySelectorAll('.roll-note[data-selected=true]').length === 0`));
  menuClick("Undo");
  check("one Undo removes the duplicate", await until(`${rollNotes} === ${notesN}`));

  // Editing lanes: the keyboard in a focused lane, then drawing a new lane with the mouse; each is one undoable edit.
  const statusText = (): Promise<string> => js<string>(`document.querySelector('[role=status]').textContent`);
  const laneSel = (prefix: string): string => `document.querySelector('.lane-points[aria-label^="${prefix}"]')`;
  await js(`${laneSel("Lane 1, Macro 1")}.focus()`);
  await key("Up");
  check("Up in a focused lane raises the point and saves it", await until(`document.querySelector('[role=status]').textContent.includes('Macro 1: 1 at step 1.1')`), await statusText());
  await js(`(() => { const s = document.querySelector('.lane-add select'); s.value = '12'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  check("a lane can be added", await until(`!!${laneSel("Lane 12, Pan: empty")}`));
  await js(`${laneSel("Lane 12, Pan")}.scrollIntoView({ block: 'center' })`);
  await wait(200);
  const lr = await js<{ x: number; y: number; w: number; h: number }>(`(() => { const b = ${laneSel("Lane 12, Pan")}.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; })()`);
  await mouse("mouseDown", lr.x + 3, lr.y + lr.h * 0.8); await mouse("mouseMove", lr.x + lr.w * 0.12, lr.y + lr.h * 0.5); await mouse("mouseMove", lr.x + lr.w * 0.25, lr.y + lr.h * 0.2); await mouse("mouseUp", lr.x + lr.w * 0.25, lr.y + lr.h * 0.2);
  // Drawn from 20 % to 80 % of the lane's height: values about 25 to 100.
  check("drawing with the mouse saves a run of points in one edit, at the heights drawn", await until(`(() => { const m = /^Lane 12, Pan: \\d+ points, values (\\d+)–(\\d+)/.exec(${laneSel("Lane 12, Pan")}?.getAttribute('aria-label') ?? ''); return !!m && +m[1] < 40 && +m[2] > 85 && +m[2] < 115; })()`),
    `${await js<string>(`${laneSel("Lane 12, Pan")}?.getAttribute('aria-label') ?? 'none'`)} · ${await statusText()}`);
  menuClick("Undo");
  check("Undo removes the drawn points", await until(`!!${laneSel("Lane 12, Pan: empty")}`));
  menuClick("Undo");
  check("a second Undo restores the macro lane", await until(`!!${laneSel("Lane 1, Macro 1: 24 points, values 0–115")}`));
  check("each drum's lanes can be chosen for editing", await js<boolean>(`document.querySelector('.drum-automation > label select')?.options.length === 4`));

  // Drum lanes: Enter adds a hit at the cursor; a click selects it; dragging moves it two steps; Undo puts it back.
  await js(`document.querySelector('.drum-editor').scrollIntoView({ block: 'center' })`);
  await js(`document.querySelector('.drum-editor').focus()`);
  const sixths = `document.querySelectorAll('.drum-sixth:not([data-ghost])').length`;
  const hitsBefore = await js<number>(sixths);
  for (let i = 0; i < 3; i++) await key("Down");
  for (let i = 0; i < 9; i++) await key("Right");
  await key("Enter");
  check("Enter in the drum lanes adds a hit at the cursor", await until(`${sixths} === ${hitsBefore + 1}`), `${hitsBefore} → ${await js<number>(sixths)}`);
  const hitAt = (x: number): string => `[...document.querySelectorAll('.drum-sixth:not([data-ghost])')].find(e => e.style.getPropertyValue('--y') === '3' && e.style.getPropertyValue('--x') === '${x}')`;
  const hitBox = async (x: number): Promise<{ x: number; y: number; w: number; h: number }> => (await until(`!!${hitAt(x)}`), js(`(() => { const b = ${hitAt(x)}.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; })()`));
  let h0 = await hitBox(9);
  await mouse("mouseDown", h0.x + h0.w / 2, h0.y + h0.h / 2); await mouse("mouseUp", h0.x + h0.w / 2, h0.y + h0.h / 2);
  check("a click on a hit selects it", await until(`${hitAt(9)}?.getAttribute('data-selected') === 'true'`));
  h0 = await hitBox(9);
  await mouse("mouseDown", h0.x + h0.w / 2, h0.y + h0.h / 2); await mouse("mouseMove", h0.x + h0.w / 2 + stepPx, h0.y + h0.h / 2); await mouse("mouseMove", h0.x + h0.w / 2 + 2 * stepPx, h0.y + h0.h / 2);
  check("dragging a hit shows where it will land", await until(`!!document.querySelector('.drum-sixth[data-ghost]')`));
  await mouse("mouseUp", h0.x + h0.w / 2 + 2 * stepPx, h0.y + h0.h / 2);
  check("dragging a hit moves it two steps", await until(`!!${hitAt(11)} && !${hitAt(9)}`));
  menuClick("Undo");
  check("one Undo puts the moved hit back", await until(`!!${hitAt(9)} && !${hitAt(11)}`));
  // A box drawn across the lane selects the hit; Delete removes it.
  const laneBox = await js<{ x: number; y: number }>(`(() => { const b = document.querySelector('.drum-body').getBoundingClientRect(); return { x: b.left, y: b.top }; })()`);
  h0 = await hitBox(9);
  await mouse("mouseDown", h0.x - stepPx, laneBox.y + 3); await mouse("mouseMove", h0.x + h0.w + stepPx, h0.y + h0.h / 2); await mouse("mouseUp", h0.x + h0.w + stepPx, h0.y + h0.h / 2);
  check("a box drawn over a hit selects it", await until(`${hitAt(9)}?.getAttribute('data-selected') === 'true'`));
  await key("Delete");
  check("Delete removes the selected hits", await until(`!${hitAt(9)}`));

  const unnamed = await js<number>(`[...document.querySelectorAll('button, [role=application], input, select')].filter(b => !(b.getAttribute('aria-label') || b.textContent.trim() || b.labels?.length)).length`);
  check("every control has an accessible name", unnamed === 0, `${unnamed} without`);

  // The Circuit panel is always on screen.
  await until(`!!document.querySelector('.grid .pad')`);
  const motion = await js<string>(`getComputedStyle(document.querySelector('.grid .pad')).transitionDuration`);
  await wc.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await wait(200);
  const reduced = await js<string>(`getComputedStyle(document.querySelector('.grid .pad')).transitionDuration`);
  check("pads animate normally and not under reduced motion", motion.includes("0.09s") && reduced.split(",").every((d) => d.trim() === "0s"), `${motion} → ${reduced}`);
  // Every button, field and select is at least 24 px tall (WCAG 2.5.8).
  const small = await js<string[]>(`[...document.querySelectorAll('.app button, .app select, .app input:not([type=range]):not([type=checkbox])')]
    .filter(e => e.offsetParent && e.getBoundingClientRect().height < 24).map(e => (e.getAttribute('aria-label') || e.textContent.trim() || e.tagName).slice(0, 30) + ' ' + Math.round(e.getBoundingClientRect().height))`);
  check("every control is at least 24 px tall", small.length === 0, small.slice(0, 8).join(" | "));
  // Focus, selection and the playhead look different: an outline outside, a frame with a corner notch, a top bar.
  const states = await js<{ focus: string; selected: string; notch: string }>(`(() => {
    const sel = document.querySelector('.grid .pad[data-selected=true]');
    const rule = [...document.styleSheets].flatMap(sh => [...sh.cssRules]).find(r => r.selectorText === ':focus-visible');
    return { focus: rule ? rule.cssText : 'none', selected: sel ? getComputedStyle(sel).borderTopWidth : 'none', notch: sel ? getComputedStyle(sel, '::before').borderRightWidth : 'none' }; })()`);
  check("focus is an outline outside, selection a frame with a corner notch", /solid/.test(states.focus) && /outline-offset: var\(--size-focus-ring\)/.test(states.focus) && states.selected === "2px" && states.notch === "8px", JSON.stringify(states));
  await wc.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] });
  // Hover enters with Medium/SmoothOut and leaves with the shorter Fast/SmoothIn.
  const saveAt = await js<{ x: number; y: number }>(`(() => { const r = [...document.querySelectorAll('button')].find(b => b.textContent === 'Playback ▾').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
  const restT = await js<string>(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.textContent === 'Playback ▾'); const c = getComputedStyle(b); return c.transitionDuration + ' ' + c.transitionTimingFunction; })()`);
  wc.sendInputEvent({ type: "mouseMove", x: saveAt.x, y: saveAt.y });
  await wait(120);
  const hoverT = await js<string>(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.textContent === 'Playback ▾'); const c = getComputedStyle(b); return c.transitionDuration + ' ' + c.transitionTimingFunction; })()`);
  wc.sendInputEvent({ type: "mouseMove", x: 4, y: 4 });
  check("buttons enter hover with Medium/SmoothOut and leave with the shorter Fast/SmoothIn",
    restT === "0.09s cubic-bezier(0.4, 0, 1, 1)" && hoverT === "0.16s cubic-bezier(0.2, 0, 0, 1)", `rest ${restT}, hover ${hoverT}`);
  // The panel's buttons: the same pairs, on named properties only; none under reduced motion.
  const scales = `[...document.querySelectorAll('.hw-btn')].find(b => b.querySelector('.hw-label')?.textContent === 'Scales')`;
  const hwT = (): Promise<string> => js<string>(`(() => { const c = getComputedStyle(${scales}); return c.transitionProperty + ' | ' + c.transitionDuration + ' | ' + c.transitionTimingFunction; })()`);
  const hwRest = await hwT();
  const scalesAt = await js<{ x: number; y: number }>(`(() => { const r = ${scales}.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
  wc.sendInputEvent({ type: "mouseMove", x: scalesAt.x, y: scalesAt.y });
  await wait(120);
  const hwHover = await hwT();
  wc.sendInputEvent({ type: "mouseMove", x: 4, y: 4 });
  await wc.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await wait(200);
  const hwReduced = await hwT();
  await wc.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] });
  check("panel buttons: Medium/SmoothOut into hover, Fast/SmoothIn out, named properties, none under reduced motion",
    hwRest === "background-color, border-color | 0.09s, 0.09s | cubic-bezier(0.4, 0, 1, 1), cubic-bezier(0.4, 0, 1, 1)"
      && hwHover === "background-color, border-color | 0.16s, 0.16s | cubic-bezier(0.2, 0, 0, 1), cubic-bezier(0.2, 0, 0, 1)"
      && hwReduced.split(" | ")[1]!.split(",").every((d) => d.trim() === "0s"), `${hwRest} → ${hwHover} → reduced ${hwReduced}`);

  // Tooltips: every control in every view has one; hover shows it after the delay, keyboard focus
  // at once, Escape hides it; it enters with Fast/SmoothOut and without motion under reduced motion.
  const untipped: string[] = [];
  for (const v of ["Editor", "Scenes", "Sounds", "Mixer", "Pack", "Project"]) {
    await js(`document.querySelector('[role=tab][data-view="${v.toLowerCase()}"]').click()`);
    await wait(600);
    // A screenshot of every view, for comparing the UI before and after a change.
    writeFileSync(path.join(home, `view-${v.toLowerCase()}.png`), (await wc.capturePage()).toPNG());
    untipped.push(...await js<string[]>(`[...document.querySelectorAll('.app button, .app select, .app input, .app [role=application], .app .lane-points')]
      .filter(e => !e.closest('[data-tip]')).map(e => '${v}: ' + (e.getAttribute('aria-label') || e.textContent.trim().slice(0, 30) || e.id || e.tagName)).slice(0, 6)`));
  }
  check("every control has a tooltip", untipped.length === 0, untipped.join(" | "));
  await wait(300);
  const tipEl = `document.getElementById('app-tooltip')`;
  const saveBox = await js<{ x: number; y: number }>(`(() => { const r = [...document.querySelectorAll('button')].find(b => b.textContent === 'Playback ▾').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
  // Record the tooltip's animations the moment it appears (the entry is over in 90 ms).
  await js(`window.__tipAnim = []; new MutationObserver(() => { const t = document.getElementById('app-tooltip'); if (t && !t.hidden) window.__tipAnim.push(t.getAnimations().map(a => a.effect.getTiming().duration + ' ' + a.effect.getKeyframes()[0].easing).join()); }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] })`);
  wc.sendInputEvent({ type: "mouseMove", x: saveBox.x, y: saveBox.y });
  await wait(250);
  const early = await js<boolean>(`${tipEl}.hidden`);
  const earlyText = await js<string>(`${tipEl}.textContent.slice(0, 50) + ' / active: ' + (document.activeElement?.textContent?.slice(0, 20) || document.activeElement?.className)`);
  const shown = await until(`!${tipEl}.hidden && ${tipEl}.textContent.includes('Where playback goes')`, 1500);
  const described = await js<string>(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Playback ▾').getAttribute('aria-describedby') ?? 'none'`);
  check("hovering shows a tooltip after the delay, linked to its control", early && shown && described.includes("app-tooltip"), `hidden at 250 ms: ${early} (${earlyText}), shown: ${shown}, aria-describedby: ${described}`);
  await wait(150);
  writeFileSync(path.join(home, "tooltip.png"), (await wc.capturePage()).toPNG());
  const timing = (await js<string[]>(`window.__tipAnim`)).find(Boolean) ?? "none";
  check("the tooltip enters with Fast/SmoothOut", timing === "90 cubic-bezier(0.2, 0, 0, 1)", timing);
  wc.sendInputEvent({ type: "mouseMove", x: 4, y: 4 });
  check("leaving the control hides it", await until(`${tipEl}.hidden`));
  // Near the window's left edge the tip is kept on screen, and still grows from its trigger. The
  // library is closed once a project is open; Projects on the panel shows it.
  const projectsBtn = `[...document.querySelectorAll('.hw-btn')].find(b => b.querySelector('.hw-label')?.textContent === 'Projects')`;
  await js(`${projectsBtn}.click()`);
  check("Projects on the panel shows the library", await until(`!!document.querySelector('.library input[type=search]') && ${projectsBtn}.getAttribute('aria-pressed') === 'true'`));
  const searchAt = await js<{ x: number; y: number }>(`(() => { const r = document.querySelector('.library input[type=search]').getBoundingClientRect(); return { x: Math.round(r.x + 6), y: Math.round(r.y + r.height / 2) }; })()`);
  wc.sendInputEvent({ type: "mouseMove", x: searchAt.x, y: searchAt.y });
  const edgeTip = await until(`!${tipEl}.hidden`, 2000);
  const origin = await js<{ origin: string; offset: string }>(`(() => { const t = document.getElementById('app-tooltip'); return { origin: getComputedStyle(t).transformOrigin, offset: t.style.getPropertyValue('--tip-origin-x') }; })()`);
  wc.sendInputEvent({ type: "mouseMove", x: 4, y: 4 });
  check("a tooltip kept on screen still grows from its trigger", edgeTip && origin.offset !== "" && origin.offset !== "0px" && !origin.origin.startsWith("50%"), JSON.stringify(origin));
  await js(`${projectsBtn}.click()`);
  check("Projects again hides it", await until(`!document.querySelector('.library')`));

  // Focus events only fire in a window that has the system focus.
  win.focus(); wc.focus();
  await wait(200);
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Playback ▾').focus()`);
  await key("Tab");
  check("keyboard focus shows the focused control's tooltip at once", await until(`!${tipEl}.hidden && ${tipEl}.textContent === document.activeElement.closest('[data-tip]')?.dataset.tip`, 300),
    await js<string>(`JSON.stringify({ active: document.activeElement.textContent || document.activeElement.id, focusVisible: document.activeElement.matches(':focus-visible'), hidden: ${tipEl}.hidden, tip: ${tipEl}.textContent.slice(0, 40) })`));
  await key("Escape");
  check("Escape hides it", await until(`${tipEl}.hidden`));
  await wc.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await js(`window.__tipAnim = []`);
  await key("Tab", ["shift"]); await key("Tab");
  await until(`!${tipEl}.hidden`, 500);
  const reducedTiming = await js<string>(`(${tipEl}.hidden ? 'hidden' : 'shown') + ', animation-duration ' + getComputedStyle(${tipEl}).animationDuration + ', running ' + ${tipEl}.getAnimations().filter(a => a.playState === 'running').length`);
  check("under reduced motion the tooltip appears without motion", reducedTiming === "shown, animation-duration 0s, running 0", reducedTiming);
  await key("Escape");
  await wc.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] });

  // Playback ▾: opens from the keyboard, grows from its button, Escape closes it and returns focus.
  win.focus(); wc.focus();
  await js(`(() => { const b = ${playbackBtn}; if (b.getAttribute('aria-expanded') === 'true') b.click(); b.focus(); })()`);
  await key("Space");
  const opened = await until(`${playbackBtn}.getAttribute('aria-expanded') === 'true' && document.activeElement?.id === 'midi-out'`, 1000);
  const pop = await js<{ origin: string; anim: string }>(`(() => { const p = document.querySelector('.popover:not([hidden])'); if (!p) return { origin: 'closed', anim: '' }; return { origin: getComputedStyle(p).transformOrigin, anim: p.getAnimations().map(a => a.effect.getTiming().duration + ' ' + a.effect.getKeyframes()[0].easing).join() || getComputedStyle(p).animationName + ' ' + getComputedStyle(p).animationDuration }; })()`);
  check("Playback ▾ opens from the keyboard and focuses its first control", opened, await js<string>(`document.activeElement?.id || document.activeElement?.textContent || ''`));
  check("the Playback panel grows from its button's corner", pop.origin === "0px 0px", JSON.stringify(pop));
  await key("Escape");
  check("Escape closes Playback ▾ and puts focus back on its button", await until(`${playbackBtn}.getAttribute('aria-expanded') === 'false' && document.activeElement === ${playbackBtn}`, 1000));
  await wc.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await js(`${playbackBtn}.click()`);
  await until(`${playbackBtn}.getAttribute('aria-expanded') === 'true'`);
  const reducedPop = await js<string>(`getComputedStyle(document.querySelector('.popover:not([hidden])')).animationDuration`);
  await js(`${playbackBtn}.click()`);
  const closedAtOnce = await until(`${playbackBtn}.getAttribute('aria-expanded') === 'false'`, 200);
  check("under reduced motion the Playback panel opens and closes without motion", reducedPop === "0s" && closedAtOnce, `${reducedPop}, closed at once: ${closedAtOnce}`);
  await wc.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] });

  // ⌘2–⌘7 show a view in the pane beside the panel; the panel and the Inspector under it stay.
  const lost: string[] = [];
  for (const v of ["Sounds", "Mixer", "Pack", "Scenes", "Project"]) {
    menuClick(v);
    await until(`document.querySelector('.workspace').getAttribute('aria-label') === '${v} view'`, 1500);
    if (!(await js<boolean>(`!!document.querySelector('.inspector') && !!document.querySelector('.hw .grid .pad') && document.querySelector('[role=tab][aria-selected=true]')?.textContent === '${v}'`))) lost.push(v);
  }
  menuClick("Editor");
  const editorInspector = await until(`document.querySelector('.workspace').getAttribute('aria-label') === 'Editor view' && !!document.querySelector('.inspector')`, 1500);
  check("View › Sounds…Project show that tab, with the panel and the Inspector still there", lost.length === 0, lost.join(", "));
  check("the Inspector is labelled with what it follows", editorInspector && /^Inspector: (Synth|MIDI|Drum) \d · pattern 1( · step \d+)?$/.test(await js<string>(`document.getElementById('inspector-title')?.textContent ?? ''`)),
    await js<string>(`document.getElementById('inspector-title')?.textContent ?? 'none'`));
  // F6 moves between regions: inspector → pane → toolbar → panel (the library is closed).
  const innermost = `(() => { const a = document.activeElement; return a?.closest('#inspector')?.id ?? a?.closest('#toolbar, #library, #workspace, #device')?.id ?? 'none'; })()`;
  await js(`document.querySelector('#inspector input, #inspector select, #inspector button')?.focus()`);
  const f6s: string[] = [];
  for (let i = 0; i < 3; i++) { await key("F6"); f6s.push(await js<string>(innermost)); }
  check("F6 moves focus inspector → pane → toolbar → panel", f6s.join(" → ") === "workspace → toolbar → device", f6s.join(" → "));
  menuClick("Circuit");
  check("View › Circuit (⌘1) moves focus to the panel's pads", await until(`!!document.activeElement?.closest('.hw .grid')`));

  // Macro knobs: Synth 1's real positions; a key step is one undoable patch edit.
  const knob = `document.querySelector('.hw-knobs [role=slider][aria-label="1 Oscillator"]')`;
  const knob0 = await js<number>(`+${knob}.getAttribute('aria-valuenow')`);
  await js(`${knob}.focus()`);
  await key("Up");
  check("a macro knob step is an edit of the patch's macro position", await until(`document.querySelector('[role=status]').textContent === 'Edited: Synth 1 macro 1 at ${knob0 + 1}' && +${knob}.getAttribute('aria-valuenow') === ${knob0 + 1}`),
    await js<string>(`document.querySelector('[role=status]').textContent`));
  menuClick("Undo");
  check("Undo puts the macro knob back", await until(`+${knob}.getAttribute('aria-valuenow') === ${knob0}`));

  // Sounds › Drums: a drum's knob is an undoable edit (moved here from Project).
  menuClick("Sounds");
  await until(`[...document.querySelectorAll('.patch-head .btn')].some(b => b.textContent === 'Drums')`);
  await js(`[...document.querySelectorAll('.patch-head .btn')].find(b => b.textContent === 'Drums').click()`);
  await until(`!!document.querySelector('[aria-label="Drum sounds"] label.slider')`);
  const drumPitch = `[...document.querySelector('[aria-label="Drum sounds"] fieldset').querySelectorAll('label.slider')].find(l => l.textContent.startsWith('Pitch')).querySelector('input')`;
  const pitch0 = await js<number>(`+${drumPitch}.value`);
  await js(`${drumPitch}.focus()`);
  await key("Right");
  check("Sounds › Drums: a step on Drum 1's pitch is an edit", await until(`document.querySelector('[role=status]').textContent.startsWith('Edited: Drum 1 pitch') && +${drumPitch}.value === ${pitch0 + 1}`),
    await js<string>(`document.querySelector('[role=status]').textContent`));
  menuClick("Undo");
  check("Undo puts Drum 1's pitch back", await until(`+${drumPitch}.value === ${pitch0}`));
  await js(`[...document.querySelectorAll('.patch-head .btn')].find(b => b.textContent === 'Synth 1').click()`);
  await until(`!!document.querySelector('[aria-label="Patch"]')`);

  wc.debugger.detach();

  // Scenes: store the current chains in scene 2.
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Scenes').click()`);
  await until(`!!document.querySelector('[aria-label^="Scene 2:"]')`);
  await js(`document.querySelector('[aria-label^="Scene 2:"]').click()`);
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Store current chains in scene 2').click()`);
  check("storing the current chains saves scene 2", await until(`document.querySelector('[aria-label^="Scene 2:"]').getAttribute('aria-label').startsWith('Scene 2: saved')`));
  const shot3 = path.join(home, "scenes-view.png");
  writeFileSync(shot3, (await wc.capturePage()).toPNG());

  // Mixer: one keyboard step on a level is one edit; mute marks the strip; both undo.
  const click = (label: string): Promise<unknown> => js(`[...document.querySelectorAll('button')].find(b => b.textContent === '${label}').click()`);
  await click("Mixer");
  check("the Mixer shows a strip per track", await until(`document.querySelectorAll('.strip').length === 8`));
  const level = `document.querySelector('.strip input[type=range]')`;
  const level0 = await js<number>(`+${level}.value`);
  await js(`${level}.focus()`);
  await key("Right");
  check("a key on a level slider saves one edit", await until(`document.querySelector('[role=status]').textContent === 'Edited: Synth 1 level ${level0 + 1}'`),
    await js<string>(`document.querySelector('[role=status]').textContent`));
  await js(`[...document.querySelector('.strip').querySelectorAll('button')].find(b => b.textContent === 'Mute').click()`);
  check("Mute marks the strip silent", await until(`document.querySelector('.strip').dataset.silent === 'true'`));
  await js(`[...document.querySelectorAll('.strip')][4].querySelectorAll('button')[1].click()`);
  check("Solo on Drum 1 silences every other strip", await until(`[...document.querySelectorAll('.strip')].filter(s => s.dataset.silent === 'true').length === 7`));
  writeFileSync(path.join(home, "mixer-view.png"), (await wc.capturePage()).toPNG());
  await js(`[...document.querySelectorAll('.strip')][4].querySelectorAll('button')[1].click()`);
  await js(`[...document.querySelector('.strip').querySelectorAll('button')].find(b => b.textContent === 'Mute').click()`);
  await click("Undo");
  check("Undo puts the level back", await until(`+${level}.value === ${level0}`));

  // Project: the root transposes what the pads and steps show; the keyboard follows the scale.
  await click("Project");
  await until(`!!document.querySelector('.project-settings select')`);
  const pick = (n: number, v: string): Promise<unknown> => js(`(() => { const s = document.querySelectorAll('.project-settings select')[${n}]; s.value = '${v}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await pick(0, "2");
  check("choosing root D is an edit", await until(`document.querySelector('[role=status]').textContent === 'Edited: root D'`));
  await pick(1, "1");
  check("choosing Major is an edit", await until(`document.querySelector('[role=status]').textContent === 'Edited: scale Major'`));
  writeFileSync(path.join(home, "project-view.png"), (await wc.capturePage()).toPNG());
  check("a stored C4 shows as D4 with root D", await until(`${step1}.getAttribute('aria-label').startsWith('Step 1: D4')`), await js<string>(`${step1}.getAttribute('aria-label')`));
  const keyLabels = await js<string[]>(`[...document.querySelectorAll('.pad.key')].slice(8).map(b => b.textContent.replace(' ●', ''))`);
  check("the bottom row of keys climbs D major", keyLabels.join(" ") === "D3 E3 F♯3 G3 A3 B3 C♯4 D4", keyLabels.join(" "));
  writeFileSync(path.join(home, "circuit-scale.png"), (await wc.capturePage()).toPNG());
  await click("Undo"); await click("Undo");
  check("Undo returns to C natural minor", await until(`${step1}.getAttribute('aria-label').startsWith('Step 1: C4') && [...document.querySelectorAll('.pad.key')].slice(8).map(b => b.textContent.replace(' ●', '')).join(' ') === 'C3 D3 D♯3 F3 G3 G♯3 A♯3 C4'`),
    await js<string>(`[...document.querySelectorAll('.pad.key')].slice(8).map(b => b.textContent).join(' ')`));

  // An edit from outside (as the MCP server makes it) shows in the window.
  const link = await SocketClient.connect(path.join(home, ".circuit-desk.sock"));
  check("the app serves the MCP link", !!link);
  await link?.call("setSteps", ["p1", "Synth 1", 1, [{ step: 5, notes: [{ note: 72, velocity: 100, gate: 6, micro: 0 }] }]]);
  check("an edit through the link shows in the window", await until(`document.querySelector('[aria-label^="Step 5:"]').getAttribute('aria-pressed') === 'true'`));
  link?.close();

  // Built-in preview: the default output, playing through the engine.
  await openPlayback();
  check("the built-in preview is the default output", (await js<string>(`document.getElementById('midi-out').value`)) === "preview");
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Play')).click()`);
  check("the built-in preview plays (playhead moves, no error)", await until(`!!document.querySelector('.pad[data-playing=true]') && !document.querySelector('[role=alert]')`),
    await js<string>(`document.querySelector('[role=alert]')?.textContent ?? ''`));
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Stop')).click()`);
  await until(`!document.querySelector('[data-playing=true]')`);

  // The pack view lists the pack's samples and plays one.
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Pack').click()`);
  check("the pack view lists the samples and marks the drums that use one", await until(`!!document.querySelector('[aria-label^="Play sample 1, Burst, used by Drum 1"]')`),
    await js<string>(`document.querySelector('.pad.sample')?.getAttribute('aria-label') ?? 'none'`));
  await js(`document.querySelector('[aria-label^="Play sample 1"]').click()`);
  await wait(300);
  check("auditioning a sample plays without an error", !(await js<boolean>(`!!document.querySelector('[role=alert]') || /could not/.test(document.querySelector('.empty')?.textContent ?? '')`)));
  // The pack's synth patches: listed with category and CIRCUIT-HACKS data, and auditioned on the Nova preview.
  check("the pack view lists the synth patches, marking CIRCUIT-HACKS data as kept on the official firmware",
    await until(`!!document.querySelector('[aria-label="Hear patch Initial Patch, Bass, bank 1 slot 1, CIRCUIT-HACKS data, kept"]') && !!document.querySelector('[aria-label="Hear patch Initial Patch, None, bank 1 slot 2"]')`),
    await js<string>(`[...document.querySelectorAll('.pad.patch')].map(b => b.getAttribute('aria-label')).join(' | ') || 'none'`));
  await js(`document.querySelector('[aria-label^="Hear patch Initial Patch, None"]').click()`);
  check("choosing a pack patch selects it and plays without an error",
    await until(`document.querySelector('[aria-label^="Hear patch Initial Patch, None"]').getAttribute('aria-pressed') === 'true'`) && !(await js<boolean>(`!!document.querySelector('[role=alert]')`)),
    await js<string>(`document.querySelector('[role=alert]')?.textContent ?? ''`));

  // Patch editing: a pack patch loads into Synth 2 and opens in the Patch view; pages move with
  // the arrow keys; one keyboard step on a slider is one undoable edit, named by parameter and
  // marked partial; the patch exports as .syx; Play sounds it without an error.
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Edit in Synth 2').click()`);
  check("Edit in Synth 2 loads the pack patch and opens the Patch view",
    await until(`!!document.querySelector('[aria-label="Patch"]') && [...document.querySelectorAll('.patch-head .btn')].find(b => b.textContent === 'Synth 2')?.getAttribute('aria-pressed') === 'true' && document.querySelector('.patch-head input[type=text]')?.value === 'Initial Patch'`),
    await js<string>(`document.querySelector('[role=status]').textContent`));
  await js(`document.getElementById('patch-tab-0').focus()`);
  for (let i = 0; i < 4; i++) await key("Right");
  check("arrow keys move between the patch pages", await until(`document.getElementById('patch-tab-4')?.getAttribute('aria-selected') === 'true' && document.activeElement?.id === 'patch-tab-4'`),
    await js<string>(`document.activeElement?.id ?? 'none'`));
  const freq = `[...document.querySelectorAll('#patch-page label.slider')].find(l => l.textContent.startsWith('Frequency')).querySelector('input')`;
  await js(`${freq}.focus()`);
  await key("Left");
  check("one keyboard step on a patch slider is one edit", await until(`document.querySelector('[role=status]').textContent.includes('Synth 2 Filter frequency 126')`),
    await js<string>(`document.querySelector('[role=status]').textContent`));
  const patchLink = await SocketClient.connect(path.join(home, ".circuit-desk.sock"));
  const patchDiff = (await patchLink?.call("diffVsOriginal", ["p1"])) as { field: string; status: string }[] | undefined;
  patchLink?.close();
  check("the edit is named by parameter and marked partial", !!patchDiff?.some((r) => r.field === "Synth 2 patch: filter.frequency" && r.status === "partial"),
    JSON.stringify(patchDiff?.filter((r) => r.field.includes("patch"))));
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Export .syx').click()`);
  const syxPath = path.join(home, "Exports", "01_Smoke", "Synth 2 - Initial Patch.syx");
  check("Export .syx writes the patch as a 350-byte message", await until(`document.querySelector('[role=status]').textContent.includes('.syx')`) && (() => { try { return readFileSync(syxPath).length === 350; } catch { return false; } })(),
    await js<string>(`document.querySelector('[role=status]').textContent`));
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Play C3')).click()`);
  await wait(400);
  check("Play C3 sounds the edited patch without an error", !(await js<boolean>(`!!document.querySelector('[role=alert]')`)), await js<string>(`document.querySelector('[role=alert]')?.textContent ?? ''`));
  // MIDI 1 / 2 each choose a built-in preview sound; the choice is remembered and Play C3 sounds it.
  const soundPage = (label: string) => js(`[...document.querySelectorAll('.patch-head .btn')].find(b => b.textContent === '${label}').click()`);
  await soundPage("MIDI 2");
  check("MIDI 2 has a preview sound, Round Bass by default, and no own synth",
    await until(`document.getElementById('midi-sound')?.value === 'bass' && !document.querySelector('[aria-label="MIDI 2 own synth"]')`));
  await js(`(() => { const s = document.getElementById('midi-sound'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'pluck'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  check("choosing a sound is remembered", await until(`document.getElementById('midi-sound').value === 'pluck' && localStorage.getItem('circuit-desk.midi-sounds') === '["keys","pluck"]'`),
    await js<string>(`localStorage.getItem('circuit-desk.midi-sounds') ?? 'none'`));
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Play C3')).click()`);
  await wait(400);
  check("Play C3 sounds the MIDI preview sound without an error", !(await js<boolean>(`!!document.querySelector('[role=alert]')`)), await js<string>(`document.querySelector('[role=alert]')?.textContent ?? ''`));
  const chooseMidi = (v: string): Promise<unknown> => js(`(() => { const s = document.getElementById('midi-sound'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, '${v}'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const groups = await js<string>(`[...document.querySelectorAll('#midi-sound optgroup')].map(g => g.label + ' ' + g.children.length).join(', ')`);
  await chooseMidi("pack:0:1");
  check("the picker also offers the pack's synth patches, grouped by bank, and keeps the choice",
    groups.startsWith("Built-in presets ") && groups.endsWith("This pack · bank 1 2") && await until(`document.getElementById('midi-sound').value === 'pack:0:1' && localStorage.getItem('circuit-desk.midi-sounds') === '["keys","pack:0:1"]'`),
    `${groups} | ${await js<string>(`document.getElementById('midi-sound').value`)}`);
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Play C3')).click()`);
  await wait(400);
  check("Play C3 sounds a pack patch on MIDI 2 without an error", !(await js<boolean>(`!!document.querySelector('[role=alert]')`)));
  await chooseMidi("pluck");
  await until(`document.getElementById('midi-sound').value === 'pluck'`);
  // MIDI 1's CIRCUIT-HACKS own synth (a granular record in the project's blocks) shows below its
  // preview sound, read-only with its engine, and its pages move with the arrow keys.
  await soundPage("MIDI 1");
  check("MIDI 1's own synth shows read-only with its engine",
    await until(`!!document.querySelector('[aria-label="MIDI 1 own synth"]') && document.querySelector('[aria-label="MIDI 1 own synth"] .hint').textContent.includes('Granular engine, patch "Smoke Grain"') && !document.querySelector('#own-page input, #own-page select') && document.getElementById('midi-sound')?.value === 'keys'`),
    await js<string>(`document.querySelector('[aria-label="MIDI 1 own synth"]')?.textContent?.slice(0, 200) ?? 'none'`));
  await js(`document.getElementById('own-tab-0').focus()`);
  await key("Right"); await key("Right");
  check("arrow keys move between the own synth's pages, granular page included",
    await until(`document.getElementById('own-tab-2')?.getAttribute('aria-selected') === 'true' && document.activeElement?.id === 'own-tab-2' && document.getElementById('own-tab-2').textContent === 'Granular' && [...document.querySelectorAll('#own-page tbody tr')].some(r => r.textContent.startsWith('Pitch+12'))`),
    await js<string>(`document.activeElement?.id + ' ' + (document.querySelector('#own-page tbody')?.textContent?.slice(0, 120) ?? '')`));
  // CIRCUIT-HACKS: an example patch is written into the project as MIDI 2's own synth, from the
  // keyboard, and undone again; the firmware goes back to the official one for the checks that follow.
  {
    const link = await SocketClient.connect(path.join(home, ".circuit-desk.sock"));
    await link?.call("setFirmware", ["circuit-hacks"]);
    await soundPage("MIDI 2");
    const button = (label: string): string => `[...document.querySelectorAll('.patch-head button')].find(b => b.textContent.trim() === '${label}')`;
    await until(`!!${button("Write to project")}`);
    // Enter with its character, as a keyboard sends it: that is what presses a focused button.
    const press = async (): Promise<void> => {
      wc.sendInputEvent({ type: "keyDown", keyCode: "Return" }); wc.sendInputEvent({ type: "char", keyCode: "\r" }); wc.sendInputEvent({ type: "keyUp", keyCode: "Return" });
      await wait(250);
    };
    await js(`${button("Write to project")}.focus()`);
    await press();
    check("Write to project saves the chosen patch as MIDI 2's own synth, and says it is unverified",
      await until(`document.querySelector('[role=status]').textContent === 'Edited: wrote "Ladder Bass" as MIDI 2\\'s own synth (unverified on a device)' && !!document.querySelector('[aria-label="MIDI 2 own synth"]') && !!${button("Remove from project")} && document.activeElement?.id === 'midi-sound'`),
      await js<string>(`document.activeElement?.id + ' ' + document.querySelector('[role=status]').textContent`));
    writeFileSync(path.join(home, "midi-write.png"), (await wc.capturePage()).toPNG());
    await js(`${button("Remove from project")}.focus()`);
    await press();
    check("Remove from project takes it out and leaves focus on the patch picker",
      await until(`!document.querySelector('[aria-label="MIDI 2 own synth"]') && !${button("Remove from project")} && document.activeElement?.id === 'midi-sound'`),
      await js<string>(`document.activeElement?.id + ' ' + document.querySelector('[role=status]').textContent`));
    await link?.call("undo", ["p1"]);
    await link?.call("undo", ["p1"]);
    check("both are undone", ((await link?.call("getOwnSynth", ["p1", 2])) ?? null) === null);
    await link?.call("setFirmware", ["official"]);
    link?.close();
  }
  // Back to Synth 1, which later checks use.
  await js(`[...document.querySelectorAll('.patch-head .btn')].find(b => b.textContent === 'Synth 1').click()`);
  await until(`[...document.querySelectorAll('.patch-head .btn')].find(b => b.textContent === 'Synth 1')?.getAttribute('aria-pressed') === 'true'`);

  // Export Preview Audio: the rendered WAV has the burst at step 1 and silence between hits.
  // The hit is added here: the drum lane checks above remove the ones they make.
  const wavLink = await SocketClient.connect(path.join(home, ".circuit-desk.sock"));
  await wavLink?.call("setDrumSteps", ["p1", "Drum 1", 1, [{ step: 1, velocity: 100 }]]);
  menuClick("Export Preview Audio");
  check("Export Preview Audio writes a WAV", await until(`document.querySelector('[role=status]').textContent.includes('(preview).wav')`, 15_000), await js<string>(`document.querySelector('[role=status]').textContent`));
  const wavPath = path.join(home, "Exports", "01_Smoke", "01_Smoke (preview).wav");
  const wav = readFileSync(wavPath);
  const ch = wav.readUInt16LE(22), frames = (wav.length - 44) / (2 * ch);
  const at = (sec: number): number => { let peak = 0; const a = Math.floor(sec * 48_000), b = Math.min(frames, a + 480); for (let i = a; i < b; i++) peak = Math.max(peak, Math.abs(wav.readInt16LE(44 + i * ch * 2)) / 32768); return peak; };
  check("the preview WAV sounds at step 1", at(0) > 0.05, `peak ${at(0).toFixed(3)}`);
  // Automation and notes reach the audio worklets by message; the render must wait for them.
  const right = (sec: number): number => { let peak = 0; const a = Math.floor(sec * 48_000); for (let i = a; i < a + 480; i++) peak = Math.max(peak, Math.abs(wav.readInt16LE(46 + i * ch * 2)) / 32768); return peak; };
  check("the preview WAV follows Drum 1's pan lane (hard left)", at(0.03) > 0.05 && right(0.03) < 0.01, `left ${at(0.03).toFixed(3)}, right ${right(0.03).toFixed(3)}`);
  const seconds = frames / 48_000, expected = 16 * 0.125 + 1.5; // 16 steps at 120 BPM, plus the render tail
  check("the preview WAV is the pattern's length plus the tail", Math.abs(seconds - expected) < 0.01, `${seconds.toFixed(3)} s`);
  check("every note has ended by the end of the WAV", at(seconds - 0.02) < 0.005, `peak at the end ${at(seconds - 0.02).toFixed(4)}`);

  // Effects: the FX switch is on by default; off renders every track dry at unity (no level 100, no pan).
  await openPlayback();
  const fxBtn = `[...document.querySelectorAll('button')].find(b => /^Preview FX (on|off)$/.test(b.textContent))`;
  check("the FX switch is on by default", (await js<string>(`${fxBtn}?.textContent ?? ''`)) === "Preview FX on");
  const peakStart = (buf: Buffer): number => { const c = buf.readUInt16LE(22); let p = 0; for (let i = 0; i < 480; i++) p = Math.max(p, Math.abs(buf.readInt16LE(44 + i * c * 2)) / 32768); return p; };
  const peakOn = peakStart(wav), wavTime = statSync(wavPath).mtimeMs;
  await js(`${fxBtn}.click()`);
  check("the FX switch turns off and says so", await until(`${fxBtn}.textContent === 'Preview FX off' && ${fxBtn}.getAttribute('aria-pressed') === 'false'`));
  menuClick("Export Preview Audio");
  for (let i = 0; i < 150 && statSync(wavPath).mtimeMs === wavTime; i++) await wait(100);
  await wait(300);
  const peakOff = peakStart(readFileSync(wavPath));
  check("with FX off the preview is the dry mix (louder than level 100 with FX on)", peakOff > peakOn * 1.1, `on ${peakOn.toFixed(3)}, off ${peakOff.toFixed(3)}`);
  await js(`${fxBtn}.click()`);

  // Synth 1 on an audible patch (the blank project's is all zeros): its note at step 3 plays on the
  // Nova voice in a worklet, after the drum burst has ended.
  await wavLink?.call("loadPackPatch", ["p1", 1, 0, 1]);
  const offTime = statSync(wavPath).mtimeMs;
  menuClick("Export Preview Audio");
  for (let i = 0; i < 150 && statSync(wavPath).mtimeMs === offTime; i++) await wait(100);
  await wait(300);
  const synthWav = readFileSync(wavPath);
  let synthPeak = 0;
  for (let i = Math.floor(0.3 * 48_000), end = i + 4800; i < end; i++) synthPeak = Math.max(synthPeak, Math.abs(synthWav.readInt16LE(44 + i * ch * 2)) / 32768);
  check("the preview WAV has Synth 1's notes", synthPeak > 0.02, `peak ${synthPeak.toFixed(3)}`);
  for (let i = 0; i < 2; i++) await wavLink?.call("undo", ["p1"]);
  wavLink?.close();

  // Playback through the fake output.
  await until(`!!document.querySelector('.grid .pad')`);
  await openPlayback();
  await js(`(() => { const s = document.getElementById('midi-out'); s.value = 'fake'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await wait(200);
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Play')).click()`);
  check("Play sends the pattern's notes with timestamps", await until(`window.__sent.some(m => m.bytes[0] === 0x90 && m.bytes[1] === 60 && m.at > 0)`), JSON.stringify(await js(`window.__sent.slice(0, 3)`)));
  check("the playhead shows on the grid", await until(`!!document.querySelector('.pad[data-playing=true]')`));
  const playBar = await js<string>(`getComputedStyle(document.querySelector('.pad[data-playing=true]')).boxShadow`);
  check("the playhead is a bar along the top of the cell, not a ring", /inset/.test(playBar) && /0px 3px 0px 0px/.test(playBar), playBar);
  check("Synth 1's macro lane goes to the Circuit as CC 80 on channel 1, with timestamps", await until(`window.__sent.some(m => m.bytes[0] === 0xb0 && m.bytes[1] === 80 && m.at > 0)`),
    JSON.stringify(await js(`window.__sent.filter(m => (m.bytes[0] & 0xf0) === 0xb0).slice(0, 4)`)));
  check("Drum 1's pan lane goes as CC 77 on channel 10", await until(`window.__sent.some(m => m.bytes[0] === 0xb9 && m.bytes[1] === 77 && m.bytes[2] === 0)`));
  check("no empty message reaches the MIDI output", await js<boolean>(`window.__sent.every(m => m.bytes.length > 0)`));
  // Cells read like the device: velocity bar on lit steps, C keys marked, used pitches tinted.
  const bar = await js<string>(`getComputedStyle(document.querySelector('.grid .pad[data-on=true]'), '::after').content`);
  check("a lit step shows its velocity as a bar", bar !== "none" && bar !== "normal" && bar !== "", bar);
  const keyColours = await js<string[]>(`(() => { const bg = (e) => getComputedStyle(e).backgroundColor; const bd = (e) => getComputedStyle(e).borderColor;
    const root = document.querySelector('.pad.key[data-root=true][data-used=false]'), plain = document.querySelector('.pad.key[data-root=false][data-used=false][data-black=false]'), used = document.querySelector('.pad.key[data-used=true][data-root=false]');
    return [root ? bd(root) : 'none', plain ? bd(plain) : 'none', used ? bg(used) : 'none', plain ? bg(plain) : 'none']; })()`);
  check("C keys have their own border, and the pitches a pattern uses are tinted", keyColours[0] !== keyColours[1] && keyColours[2] !== keyColours[3], keyColours.join(" | "));
  // What plays: changing it while playing starts the chosen part, and the pattern pad shows it.
  const chooseFrom = (v: string): Promise<unknown> => js(`(() => { const s = document.getElementById('play-from'); s.value = '${v}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await js(`window.__sent.length = 0`);
  await chooseFrom("scene:2");
  check("choosing a scene while playing plays it", await until(`document.getElementById('play-from').value === 'scene:2' && window.__sent.some(m => m.bytes[0] === 0x90) && !document.querySelector('[role=alert]')`),
    await js<string>(`document.querySelector('[role=alert]')?.textContent ?? ''`));
  await chooseFrom("pattern:1");
  // The panel's Patterns view shows which pattern each track is playing.
  const panelBtn = (name: string): string => `[...document.querySelectorAll('.hw-btn')].find(b => b.querySelector('.hw-label')?.textContent === '${name}')`;
  await js(`${panelBtn("Patterns")}.click()`);
  check("choosing a pattern plays it on every track and marks its pad", await until(`document.querySelectorAll('.pattern-pad[data-playing=true]').length >= 1 && !document.querySelector('[role=alert]')`),
    await js<string>(`document.querySelector('[role=alert]')?.textContent ?? ''`));
  await js(`${panelBtn("Note")}.click()`);
  await chooseFrom("current");
  const shotPlaying = path.join(home, "playing.png");
  writeFileSync(shotPlaying, (await wc.capturePage()).toPNG());
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Stop')).click()`);
  check("Stop sends All Notes Off and clears the playhead", await until(`window.__sent.some(m => m.bytes[0] === 0xb0 && m.bytes[1] === 123) && !document.querySelector('[data-playing=true]')`));
  const sysex = await js<number>(`window.__sent.filter(m => m.bytes[0] === 0xf0).length`);
  check("no SysEx is ever sent", sysex === 0);

  // Record: the fake input plays into Synth 1's playing pattern; turning Record off writes the take
  // (a note with its micro-step and gate, and a macro knob move) as one undoable edit.
  const edits = (): Promise<number> => js<number>(`Number((document.querySelector('.project-name').textContent.match(/(\\d+) edits?/) ?? [0, 0])[1])`);
  const recLink = await SocketClient.connect(path.join(home, ".circuit-desk.sock"));
  await js(`[...document.querySelectorAll('[role=radio]')].find(b => b.textContent.includes('Synth 1'))?.click()`);
  await openPlayback();
  await js(`(() => { const s = document.getElementById('midi-in'); s.value = 'fake-in'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  check("Record lists the MIDI input", (await js<string>(`document.getElementById('midi-in').value`)) === "fake-in", await js<string>(`[...document.getElementById('midi-in').options].map(o => o.text).join(', ')`));
  await js(`(() => { const s = document.getElementById('record-mode'); s.value = 'overdub'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const recEditsBefore = await edits();
  await js(`document.getElementById('record').click()`);
  check("Record starts playback and says what it records into", await until(`document.getElementById('record').getAttribute('aria-pressed') === 'true' && document.querySelector('.rec-status').textContent.includes('Recording Synth 1 pattern 1')`),
    await js<string>(`document.querySelector('.rec-status').textContent + ' | ' + document.querySelector('[role=status]').textContent`));
  await wait(150);
  await js(`window.__play([0x90, 67, 90]); window.__play([0xb0, 81, 99]); window.__play([0xb0, 7, 50])`);
  await wait(300);
  await js(`window.__play([0x80, 67, 0])`);
  await js(`document.getElementById('record').click()`);
  const recorded = await until(`document.querySelector('[role=status]').textContent.includes('Recorded 1 note and 1 automation lane into Synth 1 pattern 1')`, 4000);
  check("turning Record off writes the take and says so", recorded, await status());
  check("the take is one edit", (await edits()) === recEditsBefore + 1, `${recEditsBefore} → ${await edits()}`);
  const recPat = await recLink?.call("getPattern", ["p1", "Synth 1", 1]) as { steps: { step: number; notes: { note: number; velocity: number; gate: number }[] }[] } | undefined;
  const recNote = recPat?.steps.flatMap((s) => s.notes).find((n) => n.note === 67);
  check("the recorded note is in the pattern with its velocity and a gate of about 2 steps", !!recNote && recNote.velocity === 90 && recNote.gate >= 6 && recNote.gate <= 24, JSON.stringify(recNote));
  const recAuto = await recLink?.call("getAutomation", ["p1", "Synth 1", 1]) as { lanes: { lane: number; points: (number | null)[] }[] } | undefined;
  check("the macro 2 knob (CC 81) is on lane 2; CC 7 has no lane and is left out", !!recAuto?.lanes.find((l) => l.lane === 2)?.points.includes(99) && (recAuto?.lanes.length ?? 0) === 2,
    JSON.stringify(recAuto?.lanes.map((l) => l.lane)));
  check("Record is still playing after the take, until Stop", await js<boolean>(`[...document.querySelectorAll('button')].some(b => b.textContent.includes('Stop'))`));
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Stop')).click()`);
  menuClick("Undo");
  const undoneEdits = await until(`!document.querySelector('.project-name').textContent.includes('${recEditsBefore + 1} edit')`);
  const undone = await recLink?.call("getPattern", ["p1", "Synth 1", 1]) as { steps: { notes: { note: number }[] }[] } | undefined;
  check("one Undo removes the whole take", undoneEdits && !undone?.steps.some((s) => s.notes.some((n) => n.note === 67)));

  // Capture: a phrase played on the input while not recording becomes the next empty pattern, as one edit.
  await until(`![...document.querySelectorAll('button')].some(b => b.textContent.includes('Stop'))`);
  for (const [k, pitch] of [60, 62, 64, 65].entries()) {
    await js(`window.__play([0x90, ${pitch}, ${80 + k}])`); await wait(100);
    await js(`window.__play([0x80, ${pitch}, 0])`); await wait(150);
  }
  const capEditsBefore = await edits();
  menuClick("Capture to New Pattern");
  const capturedOk = await until(`/Captured 4 notes into Synth 1 pattern \\d \\(16 steps/.test(document.querySelector('[role=status]').textContent)`, 4000);
  check("Capture turns what was just played into a new 16-step pattern and says which", capturedOk, await status());
  const capN = Number(/pattern (\d)/.exec(await status())?.[1] ?? 0);
  const capPat = capN ? await recLink?.call("getPattern", ["p1", "Synth 1", capN]) as { settings: { firstStep: number; lastStep: number }; steps: { step: number; notes: { note: number; velocity: number }[] }[] } : undefined;
  check("the captured pattern holds the phrase from step 1, with its velocities and length",
    !!capPat && capPat.settings.firstStep === 1 && capPat.settings.lastStep === 16 && capPat.steps[0]?.step === 1
      && capPat.steps.flatMap((s) => s.notes.map((n) => `${n.note}/${n.velocity}`)).join() === "60/80,62/81,64/82,65/83",
    JSON.stringify(capPat));
  check("the capture is one edit, and the pads show the new pattern", (await edits()) === capEditsBefore + 1 && await until(`document.getElementById('inspector').textContent.includes('Synth 1 · pattern ${capN}')`),
    `${capEditsBefore} → ${await edits()}; ${await js<string>(`document.getElementById('inspector-title')?.textContent ?? ''`)}`);
  menuClick("Undo");
  await until(`!document.querySelector('.project-name').textContent.includes('${capEditsBefore + 1} edit')`);
  const capUndone = capN ? await recLink?.call("getPattern", ["p1", "Synth 1", capN]) as { steps: unknown[] } : undefined;
  check("one Undo removes the captured pattern", capUndone?.steps.length === 0);
  recLink?.close();

  // Per-track MIDI channels: Custom in Playback ▾ moves a track to another channel, for playback and exports.
  await openPlayback();
  const chooseIn = (id: string, v: string): Promise<unknown> => js(`(() => { const s = document.getElementById('${id}'); s.value = '${v}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await chooseIn("play-target", "custom");
  check("Custom shows a channel for each of the 8 tracks and a note for each drum, the Circuit's to start",
    await until(`document.querySelectorAll('[id^=midi-channel-]').length === 8 && document.querySelectorAll('.midi-map input[type=number]').length === 4`)
    && (await js<string>(`[...document.querySelectorAll('[id^=midi-channel-]')].map(s => s.value).join()`)) === "1,2,3,4,10,10,10,10",
    await js<string>(`[...document.querySelectorAll('[id^=midi-channel-]')].map(s => s.value).join()`));
  const mapNamed = await js<number>(`[...document.querySelectorAll('.midi-map select, .midi-map input, .midi-map button')].filter(c => !c.labels?.[0]?.textContent.trim() && !c.textContent.trim() || !c.closest('[data-tip]')).length`);
  check("every channel control has a label and a tooltip", mapNamed === 0, `${mapNamed} without`);
  await wait(400);
  writeFileSync(path.join(home, "view-custom-channels.png"), (await wc.capturePage()).toPNG());
  await chooseIn("midi-channel-1", "5");
  check("a custom channel is remembered between launches", await until(`JSON.parse(localStorage.getItem('circuit-desk.midi-map') ?? '{}').channels?.[0] === 5 && localStorage.getItem('circuit-desk.play-target') === 'custom'`));
  await js(`window.__sent.length = 0`);
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Play')).click()`);
  check("Synth 1 plays on channel 5", await until(`window.__sent.some(m => m.bytes[0] === 0x94 && m.bytes[1] === 60) && !window.__sent.some(m => m.bytes[0] === 0x90)`),
    JSON.stringify(await js(`window.__sent.filter(m => (m.bytes[0] & 0xf0) === 0x90).slice(0, 3)`)));
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Stop')).click()`);
  await until(`!document.querySelector('[data-playing=true]')`);
  menuClick("Export MIDI");
  const midPath = path.join(home, "Exports", "01_Smoke", "01_Smoke.mid");
  await until(`document.querySelector('[role=status]').textContent.includes('.mid')`, 5000);
  const mid = (() => { try { return readSmf(new Uint8Array(readFileSync(midPath))); } catch { return null; } })();
  check("Export MIDI writes Synth 1 on the custom channel 5", !!mid && mid.notes.some((n) => n.pitch === 60 && n.channel === 4) && !mid.notes.some((n) => n.channel === 0),
    mid ? JSON.stringify(mid.notes.slice(0, 4)) : "no file");
  await openPlayback();
  const reset = `[...document.querySelectorAll('.midi-map button')].find(b => b.textContent === "Reset to the Circuit's")`;
  await js(`${reset}.click()`);
  check("Reset puts the Circuit's channels back", await until(`document.getElementById('midi-channel-1').value === '1' && ${reset}.disabled`));
  await chooseIn("play-target", "circuit");
  check("For the Circuit hides the custom fields", await until(`!document.querySelector('.midi-map')`));

  // Firmware: defaults to Novation official; a choice is remembered and reported.
  await openPlayback();
  const setSelect = (id: string, v: string): Promise<unknown> => js(`(() => { const s = document.getElementById('${id}'); s.value = '${v}'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  check("the firmware is Novation official by default", (await js<string>(`document.getElementById('firmware').value`)) === "official");
  await setSelect("firmware", "circuit-hacks");
  check("choosing CIRCUIT-HACKS is remembered and reported", await until(`localStorage.getItem('circuit-desk.firmware') === 'circuit-hacks' && document.querySelector('[role=status]').textContent.includes('Firmware: CIRCUIT-HACKS')`),
    await js<string>(`document.querySelector('[role=status]').textContent`));
  // With CIRCUIT-HACKS, MIDI 1 plays the own synth: its worklet must load (one bad import takes all
  // preview audio down) and Play C3 must sound without an error.
  await js(`[...document.querySelectorAll('[role=radio]')].find(b => b.textContent.includes('MIDI 1'))?.click()`);
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Sounds').click()`);
  await js(`[...document.querySelectorAll('.patch-head .btn')].find(b => b.textContent === 'MIDI 1')?.click()`);
  check("CIRCUIT-HACKS offers MIDI 1 its project synth and the 33 example patches the release builds play",
    await until(`document.getElementById('midi-sound')?.querySelectorAll('optgroup option').length === 33 && !!document.querySelector('#midi-sound option[value=project]')`));
  await js(`(() => { const s = document.getElementById('midi-sound'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'ch09'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await wait(500);
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Play C3')).click()`);
  await wait(600);
  check("Play C3 on the own synth sounds without an error", !(await js<boolean>(`!!document.querySelector('[role=alert]')`)),
    await js<string>(`document.querySelector('[role=alert]')?.textContent ?? ''`));
  // CIRCUIT-HACKS sequencer controls in the Inspector: one undoable edit each, focus kept.
  await js(`[...document.querySelectorAll('[role=radio]')].find(b => b.textContent.includes('Synth 1'))?.click()`);
  menuClick("Circuit");
  await js(`[...document.querySelectorAll('.hw-btn')].find(b => b.querySelector('.hw-label')?.textContent === 'Note')?.click()`);
  await until(`!!${step1}`);
  await js(`${step1}.click()`);
  const modsSelect = (label: string): string => `[...document.querySelectorAll('#inspector label')].find(l => l.firstChild?.textContent === '${label}')?.querySelector('select')`;
  const choose = (label: string, v: string): Promise<unknown> => js(`(() => { const s = ${modsSelect(label)}; s.focus(); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, '${v}'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  check("CIRCUIT-HACKS shows the selected step's mods in the Inspector", await until(`!!${modsSelect("Plays")} && !${modsSelect("Plays")}.disabled`),
    await js<string>(`document.getElementById('inspector')?.textContent?.slice(0, 300) ?? 'none'`));
  await choose("Plays", "3");
  check("step frequency is one edit, and focus stays on the control", await until(`document.querySelector('[role=status]').textContent === 'Edited: Synth 1 step 1 plays: Last of every 3 (unverified on a device)' && ${modsSelect("Plays")}.value === '3' && document.activeElement === ${modsSelect("Plays")}`),
    await js<string>(`document.querySelector('[role=status]').textContent`));
  menuClick("Undo");
  check("Undo takes the step frequency back", await until(`${modsSelect("Plays")}.value === '1'`));
  await choose("Play order", "fractal");
  check("a play order is chosen from the Inspector", await until(`document.querySelector('[role=status]').textContent === 'Edited: Synth 1 pattern 1 play order fractal (unverified on a device)' && ${modsSelect("Play order")}.value === 'fractal'`),
    await js<string>(`document.querySelector('[role=status]').textContent`));
  menuClick("Undo");
  await until(`${modsSelect("Play order")}.value === 'off'`);
  const arpBox = `[...document.querySelectorAll('#inspector label.check')].find(l => l.textContent.includes('Arpeggiator on'))?.querySelector('input')`;
  await js(`${arpBox}.focus()`);
  await key("Space");
  check("the keyboard turns the arpeggiator on, which shows its settings", await until(`${arpBox}.checked && !!${modsSelect("Groove")} && document.activeElement === ${arpBox}`),
    await js<string>(`document.querySelector('[role=status]').textContent`));
  await choose("Groove", "2");
  check("an arpeggiator modifier is one edit", await until(`document.querySelector('[role=status]').textContent === 'Edited: Synth 1 pattern 1 arpeggiator groove: Swing 2:1 (unverified on a device)' && ${modsSelect("Groove")}.value === '2'`),
    await js<string>(`document.querySelector('[role=status]').textContent`));
  writeFileSync(path.join(home, "view-hacks-inspector.png"), (await wc.capturePage()).toPNG());
  menuClick("Undo"); menuClick("Undo");
  await until(`!${arpBox}.checked`);
  const jump = `[...document.querySelectorAll('#inspector label')].find(l => l.textContent.startsWith('After pattern'))?.querySelector('select')`;
  await js(`(() => { const s = ${jump}; s.focus(); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, '2'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  check("a chain rule is added from the Inspector", await until(`document.querySelector('[role=status]').textContent === 'Edited: Synth 1 pattern 1 chain rule 1 × then 2 (unverified on a device)' && ${jump}.value === '2'`),
    await js<string>(`document.querySelector('[role=status]').textContent`));
  menuClick("Undo");
  await until(`${jump}.value === ''`);
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Scenes').click()`);
  const repeats = `[...document.querySelectorAll('.scene-table label')].find(l => l.textContent.startsWith('Repeats'))?.querySelector('input')`;
  await until(`!!${repeats}`);
  await js(`${repeats}.focus()`);
  await key("Up");
  await key("Enter");
  check("the keyboard sets a scene's repeats", await until(`/scene \\d+ repeats 2 \\(unverified/.test(document.querySelector('[role=status]').textContent)`),
    await js<string>(`document.querySelector('[role=status]').textContent + ' ' + ${repeats}?.value`));
  menuClick("Undo");
  await until(`${repeats}.value === '1'`);

  await openPlayback();
  await setSelect("firmware", "official");
  await until(`localStorage.getItem('circuit-desk.firmware') === 'official'`);
  check("the official firmware hides the CIRCUIT-HACKS controls and says why", await until(`!${modsSelect("Plays")} && document.getElementById('inspector').textContent.includes('need CIRCUIT-HACKS')`));
  await openPlayback();
  await setSelect("firmware", "circuit-hacks");
  await until(`localStorage.getItem('circuit-desk.firmware') === 'circuit-hacks'`);
  // CIRCUIT-HACKS' Master FX, under the Mixer: pads held from the keyboard or latched, printed in
  // the preview WAV when latched; the official firmware has none.
  {
    await click("Mixer");
    const pad = `[...document.querySelectorAll('.mfx-pad')].find(b => b.textContent === '1 Gater')`;
    check("with CIRCUIT-HACKS the Mixer has the Master FX panel", await until(`!!${pad}`));
    await js(`${pad}.focus()`);
    wc.sendInputEvent({ type: "keyDown", keyCode: "Space" });
    await wait(250);
    const held = await js<string>(`${pad}.getAttribute('aria-pressed')`);
    wc.sendInputEvent({ type: "keyUp", keyCode: "Space" });
    await wait(250);
    check("holding Space on a pad holds the effect until the key is let go",
      held === "true" && (await js<string>(`${pad}.getAttribute('aria-pressed')`)) === "false", held);
    const exportWav = async (): Promise<Buffer> => {
      const file = path.join(home, "Exports", "01_Smoke", "01_Smoke (preview).wav");
      rmSync(file, { force: true });
      menuClick("Export Preview Audio");
      for (let t = 0; t < 150 && !existsSync(file); t++) await wait(100);
      await wait(300);
      return existsSync(file) ? readFileSync(file) : Buffer.alloc(0);
    };
    const energy = (w: Buffer): number => { let sum = 0; for (let i = 44; i + 1 < w.length; i += 2) sum += Math.abs(w.readInt16LE(i)); return sum; };
    // One drum hit to hear (taken back below).
    const fxLink = await SocketClient.connect(path.join(home, ".circuit-desk.sock"));
    await fxLink?.call("setDrumSteps", ["p1", "Drum 1", 1, [{ step: 1, velocity: 127 }]]);
    const dry = await exportWav();
    const latch = `document.querySelector('[aria-label="Latch Auto-Filter high pass"]')`;
    // A still high pass near the top: the drum hit almost goes.
    const setKnob = (label: string, v: number): Promise<unknown> => js(`(() => { const s = [...[...document.querySelectorAll('.mfx fieldset')].find(f => f.querySelector('legend').textContent === 'Auto-Filter').querySelectorAll('label')].find(l => l.querySelector('.slider-label').textContent === '${label}').querySelector('input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(s, '${v}'); s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await setKnob("Depth", 0); await setKnob("Centre", 127);
    await js(`${latch}.focus()`);
    wc.sendInputEvent({ type: "keyDown", keyCode: "Return" }); wc.sendInputEvent({ type: "char", keyCode: "\r" }); wc.sendInputEvent({ type: "keyUp", keyCode: "Return" });
    check("Latch keeps the effect on", await until(`${latch}.getAttribute('aria-pressed') === 'true'`));
    const wet = await exportWav();
    check("a latched effect is printed in the preview WAV (the worklet loaded and rendered)", wet.length > 44 && energy(wet) > 0 && energy(wet) < 0.8 * energy(dry), `dry ${energy(dry)} wet ${energy(wet)}`);
    writeFileSync(path.join(home, "master-fx.png"), (await wc.capturePage()).toPNG());
    // Live play through the Master FX worklet, with a knob turned and a pad held while it runs.
    const output = await js<string>(`document.getElementById('midi-out').value`);
    await openPlayback();
    await chooseIn("midi-out", "preview");
    menuClick("Play / Stop");
    await wait(900);
    await setKnob("Centre", 40);
    await js(`${pad}.focus()`);
    wc.sendInputEvent({ type: "keyDown", keyCode: "Space" });
    await wait(300);
    const live = await js<boolean>(`!!document.querySelector('.pad[data-playing=true]') && !document.querySelector('[role=alert]') && ${pad}.getAttribute('aria-pressed') === 'true'`);
    wc.sendInputEvent({ type: "keyUp", keyCode: "Space" });
    check("Master FX plays live: a pad holds while playing (Space does not stop playback)", live && (await until(`!!document.querySelector('.pad[data-playing=true]')`)),
      await js<string>(`document.querySelector('[role=alert]')?.textContent ?? ''`));
    menuClick("Play / Stop");
    await until(`!document.querySelector('.pad[data-playing=true]')`);
    await openPlayback();
    await chooseIn("midi-out", output);
    await js(`[...document.querySelectorAll('.mfx button')].find(b => b.textContent === 'Release all').click()`);
    await fxLink?.call("undo", ["p1"]);
    fxLink?.close();
  }
  await openPlayback();
  await setSelect("firmware", "official");
  await until(`localStorage.getItem('circuit-desk.firmware') === 'official'`);
  check("the official firmware shows no Master FX", await until(`!document.querySelector('.mfx')`));

  // Keys: the computer keyboard plays Synth 1 on the chosen output (the fake port: channel 1). Keys
  // never play while a text field or slider has focus, so first go to the pads (⌘1), as a player would.
  await js(`[...document.querySelectorAll('[role=radio]')].find(b => b.textContent.includes('Synth 1'))?.click()`);
  menuClick("Circuit");
  await until(`!!document.activeElement?.closest('.hw .grid')`);
  const keysBtn = `[...document.querySelectorAll('button')].find(b => b.textContent.includes('Keys'))`;
  const editsBefore = await js<string>(`document.querySelector('.project-name').textContent`);
  await js(`window.__sent.length = 0; ${keysBtn}.click()`);
  check("Keys turns on and says what it plays", await until(`${keysBtn}.getAttribute('aria-pressed') === 'true' && document.querySelector('.keys-status').textContent.includes('Keys: Synth 1')`),
    await js<string>(`document.querySelector('.keys-status').textContent`));
  const tap = async (k: string): Promise<void> => { wc.sendInputEvent({ type: "keyDown", keyCode: k }); await wait(80); wc.sendInputEvent({ type: "keyUp", keyCode: k }); await wait(80); };
  await tap("A");
  check("A plays C3 (60) on Synth 1's channel and releases it", await until(`window.__sent.some(m => m.bytes[0] === 0x90 && m.bytes[1] === 60 && m.bytes[2] === 100) && window.__sent.some(m => m.bytes[0] === 0x80 && m.bytes[1] === 60)`),
    JSON.stringify(await js(`window.__sent`)));
  await tap("X"); await tap("V"); await tap("W");
  check("X raises the octave and V the velocity (W = C#4 at 120)", await until(`window.__sent.some(m => m.bytes[0] === 0x90 && m.bytes[1] === 73 && m.bytes[2] === 120)`),
    JSON.stringify(await js(`window.__sent.slice(-2)`)));
  check("playing keys does not edit the project", (await js<string>(`document.querySelector('.project-name').textContent`)) === editsBefore);
  await tap("Escape");
  check("Esc turns Keys off and nothing is left sounding", await until(`${keysBtn}.getAttribute('aria-pressed') === 'false'`)
    && (await js<number>(`window.__sent.filter(m => m.bytes[0] === 0x90).length - window.__sent.filter(m => m.bytes[0] === 0x80).length`)) === 0);
  // Window-wide keys, as in Live: M is Keys on and off (also from the pads), Space plays and stops
  // unless focus is on something that uses Space, ? and Help › Keyboard Shortcuts list every key.
  const playBtn = `[...document.querySelectorAll('button')].find(b => b.textContent.includes('Play') || b.textContent.includes('Stop'))`;
  await key("M");
  check("M turns Keys on from the pads", await until(`${keysBtn}.getAttribute('aria-pressed') === 'true'`));
  await key("M");
  check("M again turns Keys off", await until(`${keysBtn}.getAttribute('aria-pressed') === 'false'`));
  await js(`document.activeElement instanceof HTMLElement && document.activeElement.blur()`);
  await key("Space");
  check("Space plays when focus is on no control", await until(`${playBtn}.getAttribute('aria-pressed') === 'true'`, 5000));
  await key("Space");
  check("Space stops it again", await until(`${playBtn}.getAttribute('aria-pressed') === 'false'`, 5000));
  await js(`${playBtn}.focus()`);
  const wasStopped = await js<boolean>(`${playBtn}.getAttribute('aria-pressed') === 'false'`);
  await key("Space");
  check("Space on a focused button presses that button once (not twice)", wasStopped && await until(`${playBtn}.getAttribute('aria-pressed') === 'true'`, 5000));
  await key("Space");
  await until(`${playBtn}.getAttribute('aria-pressed') === 'false'`, 5000);
  await js(`document.activeElement instanceof HTMLElement && document.activeElement.blur()`);
  const shortcuts = `document.querySelector('.modal')`;
  wc.sendInputEvent({ type: "keyDown", keyCode: "/", modifiers: ["shift"] });
  wc.sendInputEvent({ type: "char", keyCode: "?", modifiers: ["shift"] });
  wc.sendInputEvent({ type: "keyUp", keyCode: "/", modifiers: ["shift"] });
  await wait(250);
  check("? opens Keyboard shortcuts, with focus in its filter", await until(`${shortcuts}?.querySelector('.modal-title')?.textContent === 'Keyboard shortcuts' && document.activeElement === ${shortcuts}.querySelector('input[type=search]')`),
    await js<string>(`document.activeElement?.outerHTML.slice(0, 80)`));
  const listed = await js<{ rows: number; groups: number; undo: string; live: number }>(`(() => { const m = document.querySelector('.modal');
    const undo = [...m.querySelectorAll('tr')].find(r => r.querySelector('th').textContent === 'Undo');
    return { rows: m.querySelectorAll('tbody tr').length, groups: m.querySelectorAll('section h3').length, undo: undo ? undo.textContent : '', live: m.querySelectorAll('.live-tag').length }; })()`);
  check("it lists every shortcut by group, with Undo's keys and the Live tags", listed.rows === SHORTCUTS.length && listed.groups === GROUPS.length && /^Undo(⌘Z|Ctrl\+Z)/.test(listed.undo) && listed.live >= 30, JSON.stringify(listed));
  writeFileSync(path.join(home, "view-shortcuts.png"), (await wc.capturePage()).toPNG());
  await key("M");
  check("m typed in the filter is text: it does not turn Keys on", await js<boolean>(`${shortcuts}.querySelector('input[type=search]').value.toLowerCase() === 'm' && ${keysBtn}.getAttribute('aria-pressed') === 'false'`));
  await key("Space");
  check("Space in the dialog does not play", await js<boolean>(`${playBtn}.getAttribute('aria-pressed') === 'false'`));
  await js(`(() => { const el = document.querySelector('.modal input[type=search]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'record'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const filtered = await js<string[]>(`[...document.querySelectorAll('.modal tbody th')].map(t => t.textContent)`);
  check("the filter narrows the list to what matches", filtered.length > 0 && filtered.length < 8 && filtered.some((t) => /^Record/.test(t)), filtered.join(" | "));
  await key("Escape");
  check("Escape closes the dialog", await until(`!${shortcuts}`));
  menuClick("Keyboard Shortcuts");
  check("Help › Keyboard Shortcuts opens it too", await until(`${shortcuts}?.querySelector('.modal-title')?.textContent === 'Keyboard shortcuts'`));
  await key("Escape");
  await until(`!${shortcuts}`);
  const helpItem = Menu.getApplicationMenu()?.items.find((i) => i.label === "Help" || i.role === "help")?.submenu?.items[0];
  check("the menu's Keyboard Shortcuts item carries ⌘/", helpItem?.label === "Keyboard Shortcuts" && helpItem.accelerator === "CmdOrCtrl+/", String(helpItem?.accelerator));
  // On the built-in preview, keys play the Nova worklet without an error.
  await openPlayback();
  await setSelect("midi-out", "preview");
  await js(`${keysBtn}.click()`);
  await tap("A");
  check("Keys on the built-in preview play without an error", await until(`document.querySelector('.keys-status').textContent.includes('preview')`) && !(await js<boolean>(`!!document.querySelector('[role=alert]')`)),
    await js<string>(`document.querySelector('[role=alert]')?.textContent ?? document.querySelector('.keys-status').textContent`));
  await tap("Escape");

  // Sound report: the last seconds of audio with the events that made them, saved under Exports/Reports.
  menuClick("Capture Last 10 Seconds (Sound Report)");
  const captured = await until(`document.querySelector('[role=status]').textContent.includes('Saved a sound report')`, 8000);
  const reportsDir = path.join(home, "Exports", "Reports");
  const reportDir = captured ? readdirSync(reportsDir).map((d) => path.join(reportsDir, d))[0] : undefined;
  const report = reportDir ? JSON.parse(readFileSync(path.join(reportDir, "report.json"), "utf8")) as { events: { source: string; route?: string; bytes: number[]; offset: number }[]; audio: { frames: number } } : null;
  // Some key note on the preview inside the window (the audio clock may have run past the 10 s, which drops the earliest).
  const keyNote = report?.events.find((e) => e.source === "keys" && e.route === "preview" && e.bytes[0] === 0x90 && e.offset > 0);
  check("Capture saves the audio and the events that made it", !!report && report.audio.frames > 0 && !!keyNote,
    `${await js<string>(`document.querySelector('[role=status]').textContent`)} | ${report ? `${report.events.length} events, ${report.audio.frames} frames` : "no report"}`);

  // File › Write to Card…: the saved copy into slot 05 of the fake card, with plan, confirmation and backup.
  const modal = `document.querySelector('.modal[role=dialog]')`;
  menuClick("Write to Card…");
  check("Write to Card opens a modal dialog and the rest of the window is inert", await until(`!!${modal} && document.querySelector('.main').hasAttribute('inert') && ${modal}.contains(document.activeElement)`),
    await js<string>(`document.activeElement?.outerHTML.slice(0, 80) ?? 'none'`));
  // Edits were made since the copy saved above: the dialog offers to save one first.
  if (await until(`[...${modal}.querySelectorAll('button')].some(b => b.textContent === 'Save a copy now')`, 2000)) {
    await js(`[...${modal}.querySelectorAll('button')].find(b => b.textContent === 'Save a copy now').click()`);
  }
  check("the dialog uses a saved copy with every edit", await until(`${modal}.textContent.includes('saved with every edit')`));
  check("the dialog lists the fake card and its pack", await until(`[...document.getElementById('card-volume').options].some(o => o.value === 'SMOKECARD') && [...document.getElementById('card-pack').options].some(o => o.textContent === '01_Card Pack')`),
    await js<string>(`${modal}.textContent.slice(0, 200)`));
  await until(`[...document.getElementById('card-slot').options].some(o => o.textContent === '05 · Old')`);
  await setSelect("card-slot", "5");
  await js(`[...${modal}.querySelectorAll('button')].find(b => b.textContent === 'Review plan').click()`);
  check("Review plan shows the backup and removal, and writes nothing", await until(`!!${modal}.querySelector('.plan') && ${modal}.querySelector('.plan').textContent.includes('05_Old.ncs') && ${modal}.querySelector('.plan').textContent.includes('nothing is written yet')`)
    && readdirSync(path.join(cardPack, "Sessions")).join() === "05_Old.ncs", await js<string>(`${modal}.querySelector('.plan')?.textContent ?? 'no plan'`));
  const writeBtn = `[...${modal}.querySelectorAll('button')].find(b => b.textContent === 'Write to card')`;
  writeFileSync(path.join(home, "card-dialog.png"), (await wc.capturePage()).toPNG());
  check("Write to card stays disabled until the plan is confirmed", await js<boolean>(`${writeBtn}.disabled`));
  await js(`document.getElementById('card-confirm').click()`);
  await js(`${writeBtn}.click()`);
  check("the write reports a byte-for-byte check and the backup", await until(`${modal}.textContent.includes('Written and checked byte for byte')`, 5000),
    await js<string>(`${modal}.querySelector('[role=alert]')?.textContent ?? ''`));
  const onCard = readdirSync(path.join(cardPack, "Sessions"));
  const newest = readdirSync(copies).filter((f) => f.endsWith(".ncs")).map((f) => path.join(copies, f)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]!;
  check("the card's slot 05 now holds the saved copy, byte for byte", onCard.length === 1 && onCard[0]!.startsWith("05_") && onCard[0] !== "05_Old.ncs" && readFileSync(path.join(cardPack, "Sessions", onCard[0]!)).equals(readFileSync(newest)), onCard.join());
  const backupsDir = path.join(home, "Card backups");
  const set = readdirSync(backupsDir)[0];
  check("the old file is backed up outside the card", !!set && readFileSync(path.join(backupsDir, set, "01_Card Pack", "Sessions", "05_Old.ncs")).equals(Buffer.from(oldOnCard)), set ?? "no backup");
  const litter = (d: string): string[] => readdirSync(d, { recursive: true }).map(String).filter((f) => /(^|\/)(\._|\.DS_Store$|\.circuit-desk-)/.test(f));
  check("nothing else is left on the card (no ._, .DS_Store or temporary file)", litter(path.join(fakeVolumes, "SMOKECARD")).length === 0, litter(path.join(fakeVolumes, "SMOKECARD")).join());
  check("every button and choice in the dialog has a tooltip", await js<boolean>(`[...${modal}.querySelectorAll('button, select')].every(el => el.closest('[data-tip]'))`));
  await key("Escape");
  check("Escape closes the dialog and the window is usable again", await until(`!${modal} && !document.querySelector('.main').hasAttribute('inert')`));

  // Pack view › Import a sample: the card copy's pack is read-only, so it is copied to ~/Circuit Desk/Packs first.
  const importWav = path.join(home, "import me.wav");
  writeFileSync(importWav, encodeWav([new Float32Array(4410).map((_, i) => 0.5 * Math.sin(i / 7)), new Float32Array(4410).map((_, i) => 0.5 * Math.sin(i / 9))], 44_100));
  // The native file picker is replaced in this (main) process, so no dialog opens.
  dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [importWav] })) as unknown as typeof dialog.showOpenDialog;
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Pack').click()`);
  const importer = `document.querySelector('.pack-import')`;
  const importBtn = (label: string): string => `[...${importer}.querySelectorAll('button')].find(b => b.textContent === '${label}')`;
  check("a pack in the card copy offers a local copy for importing", await until(`!!${importer} && !!${importBtn("Make a local copy")}`), await js<string>(`${importer}?.textContent ?? 'none'`));
  await js(`${importBtn("Make a local copy")}.click()`);
  const localPack = path.join(home, "Packs", "01_Smoke");
  check("Make a local copy copies the pack and opens the project from it", await until(`${importer}?.textContent.includes('In a local pack copy')`, 5000) && existsSync(path.join(localPack, "PCM", "00_Burst.wav")),
    await js<string>(`document.querySelector('.project-name').dataset.tip ?? ''`));
  await setSelect("import-slot", "1");
  await js(`${importBtn("Choose audio file…")}.click()`);
  await until(`${importer}.textContent.includes('import me.wav')`);
  await js(`${importBtn("Review import")}.click()`);
  check("Review import shows the conversion to 48 kHz mono and the sample memory", await until(`${importer}.textContent.includes('resampled 44100 Hz → 48000 Hz') && ${importer}.textContent.includes('mixed 2 channels') && ${importer}.textContent.includes('sample memory after it')`),
    await js<string>(`${importer}.querySelector('[role=alert]')?.textContent ?? ${importer}.textContent.slice(0, 300)`));
  await js(`${importer}.scrollIntoView()`);
  writeFileSync(path.join(home, "sample-import.png"), (await wc.capturePage()).toPNG());
  check("Import stays disabled until the plan is confirmed", await js<boolean>(`${importBtn("Import")}.disabled`));
  await js(`document.getElementById('import-confirm').click()`);
  await js(`${importBtn("Import")}.click()`);
  check("the import is checked byte for byte and the sample shows in the pack", await until(`${importer}.textContent.includes('Written and checked') && !!document.querySelector('[aria-label^="Play sample 2, import me"]')`, 5000),
    await js<string>(`${importer}.querySelector('[role=alert]')?.textContent ?? ''`));
  const imported = path.join(localPack, "PCM", "01_import me.wav");
  const head = existsSync(imported) ? (() => { const b = readFileSync(imported); return new DataView(b.buffer, b.byteOffset, 44); })() : null;
  check("the imported file is a 48 kHz 16-bit mono WAV", !!head && head.getUint16(22, true) === 1 && head.getUint32(24, true) === 48_000 && head.getUint16(34, true) === 16, imported);
  check("the card copy's pack is unchanged", readdirSync(path.join(path.dirname(path.dirname(file)), "PCM")).join() === "00_Burst.wav");
  check("every button and field of the importer has a tooltip", await js<boolean>(`[...${importer}.querySelectorAll('button, select, input')].every(el => el.closest('[data-tip]'))`));

  // An ordinary status message fades after a while; the line is then clear.
  menuClick("Undo"); menuClick("Redo");
  await until(`document.querySelector('[role=status]').textContent !== ''`);
  check("an ordinary status message clears after a few seconds", await until(`document.querySelector('[role=status]').textContent === ''`, 9000),
    await js<string>(`document.querySelector('[role=status]').textContent`));

  // The Live link with nothing listening: it says why at once, stays harmless, and turns off again.
  const liveBtn = `document.querySelector('.live-link')`;
  const t0 = Date.now();
  menuClick("Live Link");
  const liveDown = await until(`['live-not-running', 'producer-pal-not-found'].includes(${liveBtn}.dataset.state) && ${liveBtn}.getAttribute('aria-pressed') === 'true'`, 3000);
  const liveMs = Date.now() - t0;
  const liveText = await js<string>(`${liveBtn}.textContent + ' | ' + document.querySelector('.statusbar [role=status]').textContent`);
  check("Live Link (⇧⌘L) with no Live says so within 2 s, on the toggle and the status line", liveDown && liveMs < 2000 && /not running|Producer Pal not found/.test(liveText)
    && (await js<boolean>(`${liveBtn}.getAttribute('aria-keyshortcuts') === 'Shift+Meta+L' && !!${liveBtn}.dataset.tip`)), `${liveMs} ms: ${liveText}`);
  menuClick("Live Link");
  check("Live Link again turns it off", await until(`${liveBtn}.getAttribute('aria-pressed') === 'false'`), await js<string>(`${liveBtn}.textContent`));

  // Templates: Save as Template keeps a copy in Templates; New Project from Template makes a new file in Copies and opens it.
  const tplDialog = `document.querySelector('dialog.template-dialog')`;
  const typeIn = (sel: string, v: string): Promise<unknown> => js(`(() => { const el = document.querySelector('${sel}'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  menuClick("Save as Template…");
  check("Save as Template opens a modal dialog with focus inside, named after the project",
    await until(`!!${tplDialog}?.open && ${tplDialog}.contains(document.activeElement) && document.getElementById('template-name').value === 'Smoke'`),
    await js<string>(`document.activeElement?.outerHTML.slice(0, 80) ?? ''`));
  await typeIn("#template-name", "Smoke template");
  await js(`[...${tplDialog}.querySelectorAll('button')].find(b => b.type === 'submit').click()`);
  const templateFile = path.join(home, "Templates", "Smoke template.ncs");
  check("the template is saved under Templates and the dialog closes", await until(`!${tplDialog}`) && (() => { try { return statSync(templateFile).isFile(); } catch { return false; } })(),
    await js<string>(`document.querySelector('[role=status]').textContent`));
  menuClick("Save as Template…");
  await until(`!!${tplDialog}?.open`);
  await typeIn("#template-name", "Smoke template");
  await js(`[...${tplDialog}.querySelectorAll('button')].find(b => b.type === 'submit').click()`);
  check("an existing template is never overwritten: the dialog says so", await until(`${tplDialog}?.querySelector('[role=alert]')?.textContent.includes('already exists')`));
  await key("Escape");
  check("Escape closes the dialog", await until(`!${tplDialog}`));
  menuClick("New Project from Template…");
  check("New Project lists Blank and the saved template", await until(`[...(document.getElementById('template-choice')?.options ?? [])].map(o => o.value).join() === 'Blank,Smoke template'`),
    await js<string>(`[...(document.getElementById('template-choice')?.options ?? [])].map(o => o.value).join()`));
  await chooseIn("template-choice", "Smoke template");
  await typeIn("#template-name", "From smoke");
  writeFileSync(path.join(home, "view-new-project.png"), (await wc.capturePage()).toPNG());
  await js(`[...${tplDialog}.querySelectorAll('button')].find(b => b.type === 'submit').click()`);
  const created = path.join(home, "Copies", "From smoke.ncs");
  check("the new project is a new file in Copies, opened in the window", await until(`!${tplDialog} && document.querySelector('.project-name').textContent.startsWith('From smoke')`, 5000)
    && (() => { try { return statSync(created).isFile(); } catch { return false; } })(), await js<string>(`document.querySelector('.project-name').textContent`));
  check("the card copy is untouched", readFileSync(file).equals(Buffer.from(start)));

  if (reportDir) console.log(`sound report: ${reportDir}`);

  // The toolbar's Projects icon; folders fold and stay folded; search and scroll are kept.
  const icon = `document.querySelector('#toolbar [aria-label=Projects]')`;
  const folder = `document.querySelector('.library .pack button')`;
  await js(`${icon}.click()`);
  check("the toolbar's Projects icon shows the library", await until(`!!document.querySelector('.library') && ${icon}.getAttribute('aria-pressed') === 'true'`));
  await js(`(() => { const i = document.querySelector('.library input[type=search]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ''); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await until(`!${folder}.disabled`);
  await js(`${folder}.click()`);
  check("a folder collapses", await until(`${folder}.getAttribute('aria-expanded') === 'false' && document.querySelector('.library ul').offsetParent === null`));
  await js(`document.querySelector('.library [aria-label="Close projects panel"]').click()`);
  check("Close hides the panel and focus returns to the icon", await until(`!document.querySelector('.library') && document.activeElement === ${icon}`));
  await js(`${icon}.click()`);
  check("the folder is still collapsed", await until(`${folder}?.getAttribute('aria-expanded') === 'false'`));
  await js(`document.querySelector('.library [aria-label="Expand all folders"]').click()`);
  await wait(300);
  writeFileSync(path.join(home, "view-library.png"), (await wc.capturePage()).toPNG());
  const chevron = `getComputedStyle(document.querySelector('.library .chevron'))`;
  const chevronMotion = (): Promise<string> => js<string>(`${chevron}.transitionProperty + ' ' + ${chevron}.transitionDuration`);
  const moving = await chevronMotion();
  if (!wc.debugger.isAttached()) wc.debugger.attach();
  await wc.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await wait(200);
  const still = await chevronMotion();
  await wc.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] });
  check("the folder chevron turns, and not under reduced motion", moving === "transform 0.16s" && still === "transform 0s", `${moving} / ${still}`);
  check("Expand all opens it", await until(`${folder}.getAttribute('aria-expanded') === 'true'`));
  // Make the list overflow, scroll, hide and show again.
  win.setSize(1360, 640);
  await wait(300);
  await js(`(() => { const n = document.querySelector('.library'); const s = document.createElement('style'); s.id = 'tall'; s.textContent = '.library li button { min-height: 100vh; }'; document.head.append(s); n.scrollTop = 200; n.dispatchEvent(new Event('scroll')); })()`);
  await wait(200);
  const left = await js<number>(`document.querySelector('.library').scrollTop`);
  await js(`${icon}.click()`);
  await until(`!document.querySelector('.library')`);
  await js(`${icon}.click()`);
  await until(`!!document.querySelector('.library')`);
  await wait(200);
  const back = await js<number>(`document.querySelector('.library').scrollTop`);
  check("the library returns to where it was scrolled", left > 100 && back === left, `${left} → ${back}`);
  await js(`document.getElementById('tall').remove()`);
  await js(`${icon}.click()`);
  win.setSize(1360, 900);
  await wait(300);

  // Back to the card's own file (copies have no slot number).
  await js(`${icon}.click()`);
  await until(`!!document.querySelector('.library li button .slot')`);
  await js(`document.querySelector('.library li button .slot').closest('button').click()`);
  await until(`!document.querySelector('.library')`);
  await wait(500);

  // Rename from the panel: F2 or a double-click on the open project's row; Escape keeps the name.
  const row = `document.querySelector('.library [aria-current=true]')`;
  const rowField = `document.querySelector('.library .name-field')`;
  await js(`${icon}.click()`);
  await until(`!!${row}`);
  await js(`${row}.focus()`);
  await key("F2");
  check("F2 on the open project's row opens a field", await until(`!!${rowField} && document.activeElement === ${rowField}`));
  await key("Escape");
  check("Escape closes it and returns focus to the row", await until(`!${rowField} && document.activeElement === ${row}`));
  await js(`(() => { const r = ${row}; r.click(); r.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); })()`);
  check("double-clicking the open project's row opens a field, the panel staying open", await until(`!!${rowField}`));
  await key("Escape");
  await js(`${icon}.click()`);
  await until(`!document.querySelector('.library')`);

  // Rename where the name is: double-click the toolbar title.
  const title = `document.querySelector('.project-name .inline-name')`;
  const was = await js<string>(`${title}.textContent`);
  await js(`${title}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  check("double-clicking the title opens a field", await until(`document.activeElement?.matches('.project-name .name-field')`));
  await wc.insertText("Renamed");
  await key("Enter");
  check("Enter renames the project and returns focus", await until(`${title}?.textContent === 'Renamed' && document.activeElement === ${title}`), await js<string>(`document.querySelector('.project-name').textContent`));
  menuClick("Undo");
  check("Undo restores the name", await until(`${title}.textContent === ${JSON.stringify(was)}`));

  // Save: a first save makes a copy, the next overwrites it, and the opened file is left alone.
  const ncs = (): string[] => readdirSync(copies).filter((f) => f.endsWith(".ncs")).sort();
  const countBefore = ncs().length;
  writeFileSync(path.join(home, "view-toolbar.png"), (await wc.capturePage()).toPNG());
  menuClick("Save");
  check("Save makes a copy and says so", await until(`document.querySelector('[role=status]').textContent.startsWith('Saved as')`) && ncs().length === countBefore + 1, ncs().join(", "));
  check("nothing is left to save", await until(`!document.querySelector('.project-name').textContent.includes('unsaved')`));
  await js(`${title}.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  await until(`!!document.querySelector('.project-name .name-field')`);
  await wc.insertText("Twice");
  await key("Enter");
  await until(`document.querySelector('.project-name').textContent.includes('unsaved')`);
  menuClick("Save");
  check("the next Save overwrites that copy", await until(`document.querySelector('[role=status]').textContent.startsWith('Saved ') && !document.querySelector('.project-name').textContent.includes('unsaved')`) && ncs().length === countBefore + 1, ncs().join(", "));
  check("the opened original is still untouched", readFileSync(file).equals(Buffer.from(start)));
  menuClick("Undo"); // later checks expect the first name
  await until(`${title}.textContent === ${JSON.stringify(was)}`);
  const shot = path.join(home, "circuit-view.png");
  writeFileSync(shot, (await wc.capturePage()).toPNG());
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Editor').click()`);
  await wait(400);
  const shot2 = path.join(home, "editor-view.png");
  writeFileSync(shot2, (await wc.capturePage()).toPNG());
  console.log(results.join("\n"));
  console.log(`screenshots: ${shot} ${shot2} ${shotPlaying} ${shot3}`);
  console.log(`view screenshots: ${home}/view-*.png; card: ${home}/card-dialog.png ${home}/sample-import.png`);
}

void app.whenReady().then(() => setTimeout(() => {
  run().catch((e: unknown) => { console.error(e); failed = true; }).finally(() => { if (failed) console.log(results.join("\n")); app.exit(failed ? 1 : 0); });
}, 300));
