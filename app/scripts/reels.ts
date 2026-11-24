// Records short feature reels of the real app on a synthetic demo project, for the README:
// frames from webContents.capturePage, a caption bar and a pointer dot drawn into the page,
// then ffmpeg into one MP4 (and a GIF) per reel. `npm run app:reels [-- <out dir>] [--only name]`.
// Sound is muted and MIDI is faked, so nothing plays aloud or reaches a device.
import { app, BrowserWindow } from "electron";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { demoProject } from "./demo-project.ts";

const args = process.argv.slice(2).filter((a) => !a.endsWith(".ts") && a !== ".");
const onlyAt = args.indexOf("--only");
const only = onlyAt >= 0 ? args.splice(onlyAt, 2)[1] : undefined;
const outDir = path.resolve(args[0] ?? path.join(process.cwd(), "out", "reels"));
mkdirSync(outDir, { recursive: true });

const home = mkdtempSync(path.join(tmpdir(), "circuit-desk-reels-"));
const file = path.join(home, "Card copy", "Tracks", "01_Demo", "Sessions", "01_Night Drive.ncs");
mkdirSync(path.dirname(file), { recursive: true });
writeFileSync(file, demoProject());
process.env["CIRCUIT_DESK_HOME"] = home;
process.env["CIRCUIT_DESK_USER_DATA"] = path.join(home, "app-data");
process.env["CIRCUIT_DESK_OPEN"] = file;
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-background-timer-throttling");
const mainEntry: string = "../electron/main.ts";
void import(mainEntry);

const FPS = 12;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** In-page helpers: a caption bar and a pointer dot that glides to an element before acting on it. */
const OVERLAY = `(() => {
  if (window.__reel) return;
  const css = document.createElement('style');
  css.textContent = \`
    #reel-caption { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); z-index: 99999; max-width: 80%;
      padding: 10px 18px; border-radius: 10px; background: rgba(10,12,20,.86); color: #fff; font: 600 17px/1.35 system-ui, sans-serif;
      box-shadow: 0 6px 24px rgba(0,0,0,.35); text-align: center; transition: opacity .25s; }
    #reel-dot { position: fixed; z-index: 99998; width: 22px; height: 22px; margin: -11px 0 0 -11px; border-radius: 50%;
      background: rgba(255,214,10,.55); border: 2px solid #ffd60a; pointer-events: none; left: 50%; top: 50%;
      transition: left .55s cubic-bezier(.2,.8,.2,1), top .55s cubic-bezier(.2,.8,.2,1), transform .15s; }
    #reel-dot.press { transform: scale(.7); }\`;
  document.head.appendChild(css);
  const cap = document.createElement('div'); cap.id = 'reel-caption'; cap.style.opacity = '0'; document.body.appendChild(cap);
  const dot = document.createElement('div'); dot.id = 'reel-dot'; document.body.appendChild(dot);
  window.__reel = {
    caption(t) { cap.textContent = t; cap.style.opacity = t ? '1' : '0'; },
    point(el) { const r = el.getBoundingClientRect(); dot.style.left = (r.left + r.width / 2) + 'px'; dot.style.top = (r.top + r.height / 2) + 'px'; return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; },
    press() { dot.classList.add('press'); setTimeout(() => dot.classList.remove('press'), 160); },
  };
})()`;

interface Reel { name: string; title: string; run: (r: Recorder) => Promise<void> }

class Recorder {
  frames = 0;
  private dir = "";
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  readonly win: BrowserWindow;
  constructor(win: BrowserWindow) { this.win = win; }
  get wc() { return this.win.webContents; }
  js<T>(code: string): Promise<T> { return (this.wc.executeJavaScript(code) as Promise<T>).catch((e: unknown) => { throw new Error(`${(e as Error).message} in: ${code.slice(0, 140)}`); }); }
  async until(code: string, ms = 4000): Promise<void> { for (let t = 0; t < ms; t += 100) { if (await this.js<boolean>(code)) return; await wait(100); } throw new Error(`timed out: ${code.slice(0, 140)}`); }
  start(dir: string): void {
    this.dir = dir; this.frames = 0;
    this.timer = setInterval(() => {
      if (this.busy) return;
      this.busy = true;
      void this.win.webContents.capturePage().then((img) => {
        writeFileSync(path.join(this.dir, `f${String(this.frames++).padStart(5, "0")}.png`), img.toPNG());
      }).finally(() => { this.busy = false; });
    }, 1000 / FPS);
  }
  async stop(): Promise<void> { clearInterval(this.timer); while (this.busy) await wait(20); }
  caption(text: string): Promise<void> { return this.js(`window.__reel.caption(${JSON.stringify(text)})`); }
  /** Glides the dot to the element (a JS expression), then clicks it for real (mouse events at its centre). */
  async click(el: string, settle = 700): Promise<void> {
    const at = await this.js<{ x: number; y: number }>(`window.__reel.point(${el})`);
    await wait(650);
    await this.js("window.__reel.press()");
    this.wc.sendInputEvent({ type: "mouseMove", x: at.x, y: at.y });
    this.wc.sendInputEvent({ type: "mouseDown", x: at.x, y: at.y, button: "left", clickCount: 1 });
    this.wc.sendInputEvent({ type: "mouseUp", x: at.x, y: at.y, button: "left", clickCount: 1 });
    await wait(settle);
  }
  async hover(el: string, ms: number): Promise<void> {
    const at = await this.js<{ x: number; y: number }>(`window.__reel.point(${el})`);
    await wait(600);
    this.wc.sendInputEvent({ type: "mouseMove", x: at.x, y: at.y });
    await wait(ms);
  }
  async key(keyCode: string, times = 1, gap = 180): Promise<void> {
    for (let i = 0; i < times; i++) {
      this.wc.sendInputEvent({ type: "keyDown", keyCode });
      if (keyCode.length === 1 || keyCode === "Space") this.wc.sendInputEvent({ type: "char", keyCode: keyCode === "Space" ? " " : keyCode });
      this.wc.sendInputEvent({ type: "keyUp", keyCode });
      await wait(gap);
    }
  }
}

const button = (text: string) => `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)})`;
const tab = (id: string) => `document.getElementById('tab-${id}')`;

const REELS: Reel[] = [
  {
    name: "01-play", title: "Open a project and play it", run: async (r) => {
      await r.caption("Open a Circuit Tracks project from your SD card");
      await wait(1800);
      await r.caption("Play it with the built-in synth and drum preview");
      await r.click(button("▶ Play"));
      await wait(3500);
      await r.caption("Pick a track to see its pattern on the pads");
      await r.click(`document.querySelectorAll('[role=radiogroup][aria-label=Track] [role=radio]')[1]`, 1500);
      await r.click(`document.querySelectorAll('[role=radiogroup][aria-label=Track] [role=radio]')[4]`, 1500);
      await r.click(button("■ Stop"), 600);
    },
  },
  {
    name: "02-edit", title: "Edit notes in the piano roll", run: async (r) => {
      await r.click(tab("editor"), 300);
      await r.click(`document.querySelectorAll('[role=radiogroup][aria-label=Track] [role=radio]')[1]`, 900);
      await r.caption("Piano roll, velocity and automation lanes for the selected pattern");
      await wait(1800);
      await r.caption("Add notes from the keyboard: arrows move, Enter adds");
      await r.until(`!!document.querySelector('.roll')`);
      await r.js(`document.querySelector('.roll').focus()`);
      await r.key("Right", 4); await r.key("Up", 2); await r.key("Enter");
      await wait(500);
      await r.key("Right", 2); await r.key("Up", 3); await r.key("Enter");
      await wait(900);
      await r.caption("Every edit can be undone (⌘Z)");
      await r.click(button("Undo"), 900);
      await r.click(button("Redo"), 1200);
    },
  },
  {
    name: "03-mixer", title: "Mix: levels, pans, sends, FX and sidechains", run: async (r) => {
      await r.click(tab("mixer"), 900);
      await r.caption("A mixer strip per track, saved in the project");
      await wait(1500);
      await r.click(`document.querySelectorAll('.strip input[type=range]')[0]`, 300);
      await r.key("Down", 12, 90);
      await wait(600);
      await r.caption("Mute and solo while you listen");
      await r.click(`[...document.querySelectorAll('.strip')][4].querySelectorAll('button')[1]`, 1200);
      await r.click(`[...document.querySelectorAll('.strip')][4].querySelectorAll('button')[1]`, 900);
    },
  },
  {
    name: "04-project", title: "Tempo, swing, scale and root", run: async (r) => {
      await r.click(tab("project"), 900);
      await r.caption("Project settings: tempo, swing, scale and root");
      await wait(1600);
      await r.caption("Change the root: every note track transposes, as on the device");
      const sel = `[...document.querySelectorAll('label')].find(l => l.textContent.startsWith('Root')).querySelector('select')`;
      await r.js(`window.__reel.point(${sel})`);
      await wait(700);
      await r.js(`(() => { const s = ${sel}; s.value = '2'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await wait(2200);
    },
  },
  {
    name: "05-export", title: "Export to MIDI and Ableton Live", run: async (r) => {
      await r.caption("Export the project as a MIDI file or an Ableton Live set");
      await r.click(button("Export ▾"), 2200);
      await r.key("Escape");
      await r.caption("Or play it out over MIDI to the Circuit, Live or any synth");
      await r.click(button("Playback ▾"), 2200);
      await r.key("Escape");
      await wait(500);
    },
  },
  {
    name: "06-tooltips", title: "Every control explains itself", run: async (r) => {
      await r.click(tab("editor"), 600);
      await r.caption("Hover any control for a short explanation");
      await r.hover(button("Export ▾"), 2000);
      await r.hover(tab("mixer"), 2000);
      await r.caption("Keyboard focus shows it too");
      await r.js(`${tab("scenes")}.focus()`);
      await wait(2000);
    },
  },
];

async function run(): Promise<void> {
  let win: BrowserWindow | undefined;
  for (let i = 0; i < 80 && !win; i++) { win = BrowserWindow.getAllWindows()[0]; await wait(100); }
  if (!win) throw new Error("no window");
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  wc.setAudioMuted(true);
  win.setContentSize(1360, 860);
  win.show();
  // Fake MIDI, so playback never reaches a real port.
  wc.debugger.attach();
  await wc.debugger.sendCommand("Page.enable");
  await wc.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source: `
    const out = { id: "fake", name: "Circuit Tracks", send: () => {} };
    navigator.requestMIDIAccess = async () => ({ outputs: new Map([["fake", out]]), inputs: new Map(), onstatechange: null, sysexEnabled: false });` });
  wc.reload();
  await new Promise<void>((r) => wc.once("did-finish-load", () => r()));
  const rec = new Recorder(win);
  await rec.until(`document.querySelectorAll('.grid .pad').length === 32`, 8000);
  await wait(800);

  for (const reel of REELS) {
    if (only && reel.name !== only) continue;
    await rec.js(OVERLAY);
    const frames = mkdtempSync(path.join(tmpdir(), `reel-${reel.name}-`));
    rec.start(frames);
    try { await reel.run(rec); await rec.caption(""); await wait(500); }
    finally { await rec.stop(); }
    const mp4 = path.join(outDir, `${reel.name}.mp4`), gif = path.join(outDir, `${reel.name}.gif`);
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(FPS), "-i", path.join(frames, "f%05d.png"),
      "-vf", "scale=1280:-2:flags=lanczos,format=yuv420p", "-c:v", "libx264", "-crf", "22", "-movflags", "+faststart", mp4]);
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", mp4, "-vf", "fps=10,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer", gif]);
    rmSync(frames, { recursive: true, force: true });
    console.log(`${reel.name}: ${rec.frames} frames (${(rec.frames / FPS).toFixed(1)} s) → ${mp4}`);
    // Back to a known state for the next reel.
    await rec.key("Escape");
    await rec.click(tab("editor"), 300).catch(() => undefined);
  }
}

void app.whenReady().then(() => run()).then(() => { rmSync(home, { recursive: true, force: true }); app.exit(0); }, (e: unknown) => { console.error(e); app.exit(1); });
