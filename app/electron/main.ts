// Electron shell. The built window (app/dist) is served from a private app:// origin; the project
// service runs here, in the main process, and the window reaches it only through the allowlisted
// bridge in api.ts. Set CIRCUIT_DESK_DEV_URL to load the Vite dev server instead.
import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, session, shell, type MenuItemConstructorOptions } from "electron";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dispatch, isInside, ProjectService, serveSocket } from "@circuit-desk/core-service";
import { MENU_VIEWS, type DeskResult, type MenuCommand } from "./api.ts";
import { installerOpen, isInstallerWindow, openInstaller } from "./installer.ts";
import { accelerator } from "./shortcuts.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(here, "..", "dist");
const ORIGIN = "app://circuit-desk";
const DEV_URL = process.env["CIRCUIT_DESK_DEV_URL"];

const CSP = ["default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "font-src 'self' data:", "connect-src 'self'"].join("; ");

protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

// The Live link pushes from here; the window hears about each change of its state.
export const service = new ProjectService(undefined, { live: { onStatus: () => send("live-status") } });

function serveDist(): void {
  protocol.handle("app", async (request) => {
    const { pathname } = new URL(request.url);
    const rel = decodeURIComponent(pathname) === "/" ? "index.html" : decodeURIComponent(pathname);
    const file = path.normalize(path.join(DIST, rel));
    if (!file.startsWith(DIST + path.sep)) return new Response("Not found", { status: 404 });
    const res = await net.fetch(pathToFileURL(file).toString());
    const headers = new Headers(res.headers);
    headers.set("Content-Security-Policy", CSP);
    return new Response(res.body, { status: res.status, headers });
  });
}

function isAppUrl(url: string): boolean {
  return url.startsWith(ORIGIN) || (DEV_URL !== undefined && url.startsWith(DEV_URL));
}

function bridge(): void {
  ipcMain.handle("desk:call", async (event, method: unknown, args: unknown): Promise<DeskResult<unknown>> => {
    if (!isAppUrl(event.senderFrame?.url ?? "")) return { ok: false, error: "refused: not the app window" };
    const r = await dispatch(service, method, args);
    if (!r.ok && r.error.startsWith("unexpected")) console.error(r.error);
    return r;
  });
  ipcMain.handle("desk:pickProject", async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const opts = { title: "Open a Circuit Tracks project", defaultPath: service.paths.library, properties: ["openFile" as const], filters: [{ name: "Circuit Tracks project", extensions: ["ncs"] }] };
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
  ipcMain.handle("desk:pickAudio", async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const opts = { title: "Choose a sample to import", properties: ["openFile" as const], filters: [{ name: "WAV or AIFF audio", extensions: ["wav", "wave", "aif", "aiff", "aifc"] }] };
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
  ipcMain.handle("desk:switchFirmware", (event) => { if (isAppUrl(event.senderFrame?.url ?? "")) switchFirmware(); });
  ipcMain.handle("desk:installerOpen", () => installerOpen());
  ipcMain.handle("desk:reveal", (_event, p: unknown) => {
    const roots = [service.paths.copies, service.paths.exports, service.paths.templates, service.paths.cardBackups, service.paths.packs].filter((r): r is string => !!r);
    if (typeof p !== "string" || !roots.some((r) => isInside(p, r))) return;
    shell.showItemInFolder(p);
  });
}

/**
 * Web MIDI for playback is the one permission the window gets; everything else is refused.
 * Chromium asks for "midiSysex" for any Web MIDI use, even when the page asks for no SysEx, so both
 * names are allowed for the app's own pages. The no-SysEx rule is kept in the window instead: the
 * player requests access with sysex: false (the browser then refuses to send SysEx) and drops any
 * SysEx byte before sending (usePlayer.ts).
 */
const MIDI_PERMISSIONS: ReadonlySet<string> = new Set(["midi", "midiSysex"]);
function permissions(): void {
  session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => MIDI_PERMISSIONS.has(permission) && isAppUrl(origin));
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => callback(MIDI_PERMISSIONS.has(permission) && isAppUrl(details.requestingUrl)));
}

/** The app's own window (the firmware installer's is never it). */
let mainWindow: BrowserWindow | null = null;

function send(command: MenuCommand): void {
  mainWindow?.webContents.send("desk:menu", command);
}

function switchFirmware(): void {
  void openInstaller(mainWindow, (isOpen) => send(isOpen ? "installer-opened" : "installer-closed"))
    .catch((e: unknown) => dialog.showErrorBox("The firmware installer did not open", (e as Error).message));
}

function menu(): void {
  // Accelerators come from the shortcut list (shortcuts.ts), so the menu and the Keyboard Shortcuts dialog agree.
  const item = (label: string, command: MenuCommand): MenuItemConstructorOptions => {
    const acc = accelerator(command);
    return acc ? { label, accelerator: acc, click: () => send(command) } : { label, click: () => send(command) };
  };
  const template: MenuItemConstructorOptions[] = [
    { role: "appMenu" },
    { label: "File", submenu: [item("New Project from Template…", "new-project"), item("Open Project…", "open"), item("Save", "save"), item("Save a Copy", "save-copy"), item("Save as Template…", "save-template"), { type: "separator" }, item("Export MIDI", "export-midi"), item("Export Live Set", "export-als"), item("Export Preview Audio", "export-audio"), item("Export Synth Patch as .syx", "export-syx"), { type: "separator" }, item("Write to Card…", "write-card"), { label: "Switch Firmware…", click: switchFirmware }, { type: "separator" }, { role: "close" }] },
    // Undo and redo go to the window, which undoes text in a focused field or the project's last edit.
    { label: "Edit", submenu: [item("Undo", "undo"), item("Redo", "redo"), { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
    { label: "Transport", submenu: [item("Play / Stop", "play"), item("Play from Computer Keyboard", "toggle-keys"), item("Follow Playback", "toggle-follow"), item("Record", "record"), item("Capture to New Pattern", "capture-pattern"), { type: "separator" },
      item("Live Link", "toggle-live"), item("Push to Live", "push-live"), { type: "separator" }, item("Capture Last 10 Seconds (Sound Report)", "capture")] },
    { label: "View", submenu: [
      ...MENU_VIEWS.map((v, i) => item(v, `view-${(i + 1) as 1 | 2 | 3 | 4 | 5 | 6 | 7}`)),
      { type: "separator" }, item("Next View", "next-view"), item("Previous View", "prev-view"),
      { type: "separator" },
      // Not the "reload" role: reloading the installer would cut a transfer.
      { label: "Reload", accelerator: "CmdOrCtrl+R", click: (_item, win) => { if (win instanceof BrowserWindow && !isInstallerWindow(win)) win.webContents.reload(); } }, { role: "toggleDevTools" }, { role: "togglefullscreen" }] },
    { role: "windowMenu" },
    { role: "help", submenu: [item("Keyboard Shortcuts", "show-shortcuts")] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/**
 * The window's colour before the page paints: the --color-surface-body token, read from the built
 * stylesheet so it has one source (tokens.css). Without it the window keeps Electron's default.
 */
function bodyColour(): { backgroundColor?: string } {
  try {
    const assets = path.join(DIST, "assets");
    const css = readdirSync(assets).find((f) => f.endsWith(".css"));
    const m = css ? /--color-surface-body:\s*(#[0-9a-f]{3,8})/i.exec(readFileSync(path.join(assets, css), "utf8")) : null;
    return m?.[1] ? { backgroundColor: m[1] } : {};
  } catch { return {}; }
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1360, height: 900, minWidth: 900, minHeight: 640, title: "Circuit Desk", ...bodyColour(),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(here, "preload.cjs") },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e, url) => { if (!isAppUrl(url)) e.preventDefault(); });
  void win.loadURL(DEV_URL ?? `${ORIGIN}/`);
  mainWindow = win;
  win.on("closed", () => { if (mainWindow === win) mainWindow = null; });
  return win;
}

app.setName("Circuit Desk");
// Tests and probes run with their own app data, so they never collide with the copy you have open.
const userData = process.env["CIRCUIT_DESK_USER_DATA"];
if (userData) app.setPath("userData", userData);
// One app at a time: a second launch brings the open window forward instead (they would share the MCP socket).
if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => { const w = mainWindow ?? BrowserWindow.getAllWindows()[0]; if (w) { if (w.isMinimized()) w.restore(); w.focus(); } });
void app.whenReady().then(() => {
  serveDist();
  permissions();
  bridge();
  menu();
  const start = process.env["CIRCUIT_DESK_OPEN"];
  if (start) service.openProject(start);
  createWindow();
  // The MCP server talks to this app through a private local socket; its edits refresh the window.
  serveSocket(service, service.paths.socket, () => send("changed")).then(
    (server) => app.on("will-quit", () => server.close()),
    (e: unknown) => console.error(`MCP link not started: ${(e as Error).message}`),
  );
  app.on("activate", () => { if (!mainWindow) createWindow(); });
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
