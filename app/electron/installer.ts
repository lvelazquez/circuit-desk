// File › Switch Firmware…: opens CIRCUIT-HACKS' own installer page (rc_uploader.html, the user's copy;
// neither it nor any firmware is part of this app) in a window of its own. It patches, checks and
// sends the firmware; this file only fences it in. It is the one window that may send SysEx.
import { app, BrowserWindow, dialog, powerSaveBlocker, session, shell, type MessageBoxOptions } from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { installerMayRequest, isInstallerPage, looksLikeInstaller, opensInBrowser } from "./installer-rules.ts";

/** In memory only: nothing the page stores outlives the app, and no permission is shared with the app's window. */
const PARTITION = "firmware-installer";
const MIDI: ReadonlySet<string> = new Set(["midi", "midiSysex"]);

let open: BrowserWindow | null = null;
let asking = false;

export const installerOpen = (): boolean => open !== null;
export const isInstallerWindow = (win: unknown): boolean => open !== null && win === open;

const settingsFile = (): string => path.join(app.getPath("userData"), "installer.json");
function rememberedPage(): string | null {
  try { const p = (JSON.parse(readFileSync(settingsFile(), "utf8")) as { page?: unknown }).page; return typeof p === "string" ? p : null; } catch { return null; }
}

const isInstallerFile = (file: string): boolean => {
  try { return looksLikeInstaller(readFileSync(file, "utf8")); } catch { return false; }
};

const ask = (parent: BrowserWindow | null, opts: MessageBoxOptions) => (parent ? dialog.showMessageBox(parent, opts) : dialog.showMessageBox(opts));

async function choosePage(parent: BrowserWindow | null): Promise<string | null> {
  const opts = { title: "Choose CIRCUIT-HACKS' installer (rc_uploader.html)", properties: ["openFile" as const], filters: [{ name: "Installer page", extensions: ["html"] }] };
  const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
  const file = r.canceled ? undefined : r.filePaths[0];
  if (!file) return null;
  if (!isInstallerFile(file)) {
    await ask(parent, { type: "error", message: "That file is not CIRCUIT-HACKS' installer", detail: "Unzip rc_uploader.zip from the CIRCUIT-HACKS page and choose rc_uploader.html." });
    return null;
  }
  writeFileSync(settingsFile(), JSON.stringify({ page: file }));
  return file;
}

/** The checklist, and which installer file to open; null when cancelled. */
async function confirmPage(parent: BrowserWindow | null): Promise<string | null> {
  const saved = rememberedPage();
  const page = saved && isInstallerFile(saved) ? saved : null;
  const r = await ask(parent, {
    type: "warning",
    message: "Switch the firmware on your Circuit Tracks?",
    detail: [
      "Before you send anything:",
      "• Back up the SD card, and snapshot the device's internal pack.",
      "• Switch the Circuit off, then hold Scales + Preset + Note while switching it on (bootloader mode). Sending to a unit switched on normally can damage its memory.",
      "• Close Novation Components and anything else using the Circuit.",
      "Circuit Desk stops its MIDI output while the installer is open.",
      page ? `\nInstaller: ${page}` : "\nNext, choose rc_uploader.html (from rc_uploader.zip on the CIRCUIT-HACKS page). You also need Novation's official firmware file.",
    ].join("\n"),
    buttons: page ? ["Open Installer", "Choose Another File…", "Cancel"] : ["Choose File…", "Cancel"],
    defaultId: page ? 2 : 1,
    cancelId: page ? 2 : 1,
  });
  if (page && r.response === 0) return page;
  return r.response === (page ? 1 : 0) ? choosePage(parent) : null;
}

function createWindow(file: string, onClosed: () => void): BrowserWindow {
  const page = pathToFileURL(file).toString();
  const s = session.fromPartition(PARTITION);
  s.setPermissionCheckHandler((wc, permission) => MIDI.has(permission) && !!wc && isInstallerPage(wc.getURL(), page));
  s.setPermissionRequestHandler((_wc, permission, callback, details) => callback(MIDI.has(permission) && isInstallerPage(details.requestingUrl, page)));
  s.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !installerMayRequest(details.url, page) }));

  const win = new BrowserWindow({
    width: 900, height: 860, title: "Firmware installer — Circuit Desk",
    webPreferences: { partition: PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  // The window never leaves the page; its links open in the browser.
  const visit = (url: string): void => { if (opensInBrowser(url)) void shell.openExternal(url); };
  win.webContents.setWindowOpenHandler(({ url }) => { visit(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { e.preventDefault(); visit(url); });
  // ⌘R would reload the page in the middle of a transfer.
  win.webContents.on("before-input-event", (e, input) => { if (input.key === "F5" || ((input.meta || input.control) && input.key.toLowerCase() === "r")) e.preventDefault(); });
  win.on("page-title-updated", (e) => e.preventDefault());

  const awake = powerSaveBlocker.start("prevent-app-suspension");
  let sure = false;
  // Closing (or quitting) during a transfer asks first. The page's Cancel button is enabled only then.
  win.on("close", (e) => {
    if (sure || win.webContents.isCrashed()) return;
    e.preventDefault();
    void (async () => {
      const sending = await Promise.race([
        win.webContents.executeJavaScript(`document.getElementById("btnAbort")?.disabled === false`) as Promise<unknown>,
        new Promise((resolve) => setTimeout(() => resolve(true), 2000)),
      ]).catch(() => true);
      if (sending) {
        const r = await ask(win, { type: "warning", message: "A firmware transfer is running", detail: "Closing now cancels it. The Circuit should discard the incomplete update and keep its current firmware.", buttons: ["Keep Open", "Close Anyway"], defaultId: 0, cancelId: 0 });
        if (r.response !== 1) return;
      }
      sure = true;
      if (!win.isDestroyed()) win.close();
    })();
  });
  win.on("closed", () => { powerSaveBlocker.stop(awake); open = null; onClosed(); });
  void win.loadFile(file, { query: { lang: "en" } });
  return win;
}

/** Asks, then opens the installer. `onChange` hears it open and close, so the app can quiet its MIDI. */
export async function openInstaller(parent: BrowserWindow | null, onChange: (isOpen: boolean) => void): Promise<void> {
  if (open) { open.focus(); return; }
  if (asking) return;
  asking = true;
  try {
    const file = await confirmPage(parent);
    if (!file) return;
    open = createWindow(file, () => onChange(false));
    onChange(true);
  } finally { asking = false; }
}
