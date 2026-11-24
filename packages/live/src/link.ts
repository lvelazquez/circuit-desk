// The Live link: pushes a project's Session clips into the running Live set through Producer Pal,
// then keeps them in step with each edit. Each push sends only the clips whose content changed
// since the last one (an edit to one pattern resends that pattern's clip, and the scene clips
// whose chains play it). Pushes are debounced and run one at a time.
//
// Producer Pal calls used (v2.5.0 schemas):
// - ppal-read-live-set {include: ["tracks"]}: track names (index = position) and scene count.
// - ppal-update-live-set {tempo}: on a full push.
// - ppal-create-track {path: "t+", type: "midi", name, color}: a Circuit track missing from the set.
// - ppal-create-clip {path: "t<i>/s<row>", name, color, length, looping, notes}: an empty slot.
// - ppal-update-clip {path, name, color, start, length, looping, preTransforms: "delete", notes}:
//   a slot that holds a clip (notes MERGE in update-clip, so the old ones are deleted first).
// - ppal-update-clip {path, envelopes}: mixer automation, separately, as it needs Producer Pal's
//   remote script (Live 12.4+); when it fails, envelopes are left out for the rest of the session.
// - ppal-delete {path, type: "clip"}: a pattern or scene that has become empty.
// - ppal-create-scene {path: "s+,…"} and ppal-update-scene {path: "s<row>", name}: row names.
import type { Arrangement } from "@circuit-desk/export";
import { clipContent, livePlan, type ClipContent } from "./plan.ts";
import { DEFAULT_LIVE_URL, LiveError, LiveToolError, parseResult, ProducerPal, type ConnectOptions, type LiveState } from "./producer-pal.ts";

/** What the link needs from a Producer Pal connection (a fake one in tests). */
export interface LiveCaller {
  readonly tools: readonly string[];
  call(tool: string, args: Record<string, unknown>): Promise<string>;
  close(): Promise<void>;
}

export interface LinkStatus {
  state: LiveState;
  /** A sentence for people. */
  message: string;
  url: string;
  /** The project id the link follows, or null when it is off. */
  project: string | null;
  lastPush: { at: string; clips: number; calls: number } | null;
  /** What the pushes leave out or could not do. */
  notes: string[];
}

export interface PushReport { clips: number; calls: number; notes: string[] }

export interface LinkOptions extends ConnectOptions {
  /** Wait after the last edit before pushing. Default 250 ms. */
  debounceMs?: number;
  /** Opens the connection (default: ProducerPal.connect). */
  connect?: (opts: ConnectOptions) => Promise<LiveCaller>;
  /** Told after every status change. */
  onStatus?: (s: LinkStatus) => void;
}

const MESSAGES: Record<LiveState, string> = {
  off: "Live link is off.",
  connecting: "Connecting to Live…",
  connected: "Connected to Live through Producer Pal.",
  "live-not-running": "Live is not running.",
  "producer-pal-not-found": "Producer Pal not found in the Live set.",
  error: "Live link error.",
};

interface Slot { content: ClipContent; envelopeTargets: string[] }

export class LiveLink {
  private readonly opts: LinkOptions;
  private pp: LiveCaller | null = null;
  private state: LiveState = "off";
  private message = MESSAGES.off;
  private project: string | null = null;
  private lastPush: LinkStatus["lastPush"] = null;
  private notes: string[] = [];
  /** Per Circuit track / row: what was last pushed there, or null when the slot was cleared. */
  private slots = new Map<string, Slot | null>();
  private trackIndex = new Map<string, number>();
  private sceneCount = 0;
  private rowNames: string[] = [];
  private envelopesOk = true;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending: (() => Arrangement) | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(opts: LinkOptions = {}) { this.opts = opts; }

  get url(): string { return this.opts.url ?? DEFAULT_LIVE_URL; }

  status(): LinkStatus {
    return { state: this.state, message: this.message, url: this.url, project: this.project, lastPush: this.lastPush, notes: [...this.notes] };
  }

  /** The project the link follows (edits to others are not pushed). */
  get following(): string | null { return this.project; }

  private set(state: LiveState, message = MESSAGES[state]): void {
    this.state = state; this.message = message;
    this.opts.onStatus?.(this.status());
  }

  /** Turns the link on for `project`: connects and pushes every clip. Never throws; see the status. */
  async start(project: string, get: () => Arrangement): Promise<LinkStatus> {
    if (this.project !== project) this.forget();
    this.project = project;
    await this.enqueue(() => this.run(get, true));
    return this.status();
  }

  /** Turns the link off. Clips already in Live stay there. */
  async stop(): Promise<LinkStatus> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null; this.pending = null; this.project = null;
    await this.queue.catch(() => {});
    await this.disconnect();
    this.forget();
    this.notes = [];
    this.set("off");
    return this.status();
  }

  /** Pushes every clip of `get()` once (the link need not be on). Never throws; see the status. */
  async pushAll(get: () => Arrangement): Promise<LinkStatus> {
    this.forget();
    await this.enqueue(() => this.run(get, true));
    return this.status();
  }

  /** After an edit to `project`: pushes what changed, `debounceMs` after the last such call. */
  changed(project: string, get: () => Arrangement): void {
    if (this.project !== project) return;
    this.pending = get;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; void this.flush(); }, this.opts.debounceMs ?? 250);
  }

  /** Runs a scheduled push now, and waits for every push to finish. */
  async flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const get = this.pending;
    this.pending = null;
    if (get && this.project) await this.enqueue(() => this.run(get, false));
    else await this.queue.catch(() => {});
  }

  private enqueue(f: () => Promise<void>): Promise<void> {
    const next = this.queue.then(f, f);
    this.queue = next.catch(() => {});
    return next;
  }

  private forget(): void {
    this.slots.clear(); this.trackIndex.clear(); this.rowNames = []; this.sceneCount = 0; this.envelopesOk = true;
  }

  private async disconnect(): Promise<void> {
    const pp = this.pp;
    this.pp = null;
    await pp?.close();
  }

  private async run(get: () => Arrangement, full: boolean): Promise<void> {
    let a: Arrangement;
    try { a = get(); } catch (e) { this.set("error", `Could not lay the project out for Live: ${(e as Error).message}`); return; }
    if (!this.pp) {
      this.set("connecting");
      try {
        this.pp = await (this.opts.connect ?? ((o) => ProducerPal.connect(o)))(this.opts);
      } catch (e) {
        const state = e instanceof LiveError ? e.state : "error";
        this.set(state, e instanceof LiveError ? `${MESSAGES[state]} ${e.message}` : `${MESSAGES.error} ${(e as Error).message}`);
        return;
      }
      // A new connection knows nothing of the set: push everything.
      this.forget();
      full = true;
    }
    try {
      const r = await this.push(this.pp, a, full);
      this.lastPush = { at: new Date().toISOString(), clips: r.clips, calls: r.calls };
      this.notes = r.notes;
      this.set("connected", r.clips ? `${MESSAGES.connected} Pushed ${r.clips} clip${r.clips > 1 ? "s" : ""}.` : MESSAGES.connected);
    } catch (e) {
      // Not a tool's own error: the connection went away. The next edit reconnects.
      await this.disconnect();
      this.set("error", `Lost the connection to Producer Pal: ${(e as Error).message}`);
    }
  }

  private async readSet(pp: LiveCaller): Promise<void> {
    const set = parseResult(await pp.call("ppal-read-live-set", { include: ["tracks"] })) as { tracks?: { name?: unknown }[]; sceneCount?: unknown; scenes?: unknown[] } | undefined;
    if (!set || !Array.isArray(set.tracks)) throw new Error("could not read the Live set's tracks");
    this.trackIndex.clear();
    set.tracks.forEach((t, i) => { if (typeof t.name === "string" && !this.trackIndex.has(t.name)) this.trackIndex.set(t.name, i); });
    this.sceneCount = typeof set.sceneCount === "number" ? set.sceneCount : Array.isArray(set.scenes) ? set.scenes.length : this.sceneCount;
  }

  private async push(pp: LiveCaller, a: Arrangement, full: boolean): Promise<PushReport> {
    const plan = livePlan(a);
    const notes = [...plan.notes];
    let calls = 0, clips = 0;
    const call = async (tool: string, args: Record<string, unknown>): Promise<string> => { calls++; return pp.call(tool, args); };
    const has = (tool: string): boolean => pp.tools.includes(tool);

    if (full || !this.trackIndex.size) { await this.readSet(pp); calls++; }
    if (full && has("ppal-update-live-set")) {
      try { await call("ppal-update-live-set", { tempo: plan.tempo }); } catch (e) { if (!(e instanceof LiveToolError)) throw e; notes.push(`tempo not set: ${e.message}`); }
    }

    for (const c of plan.clips) {
      const key = `${c.track}/${c.row}`;
      const content = clipContent(c, plan.ppq);
      const before = this.slots.get(key);
      const same = before === undefined ? false : before === null ? !c.notes.length : JSON.stringify(before.content) === JSON.stringify(content);
      if (same && !full) continue;
      if (!c.notes.length) {
        // An empty pattern: clear the slot, unless nothing of ours can be there.
        const idx = this.trackIndex.get(c.track);
        if (idx !== undefined && (before || full)) {
          try { await call("ppal-delete", { path: `t${idx}/s${c.row}`, type: "clip" }); } catch (e) { if (!(e instanceof LiveToolError)) throw e; /* the slot was already empty */ }
        }
        this.slots.set(key, null);
        continue;
      }
      if (!this.trackIndex.has(c.track)) {
        await call("ppal-create-track", { path: "t+", type: "midi", name: c.track, color: c.color });
        await this.readSet(pp); calls++;
        if (!this.trackIndex.has(c.track)) throw new Error(`created the track ${c.track} but cannot find it in the set`);
      }
      const path = `t${this.trackIndex.get(c.track)!}/s${c.row}`;
      const body = { path, name: content.name, color: content.color, length: content.length, looping: true, notes: content.notes };
      const update = { ...body, start: "1|1", preTransforms: "delete" };
      try {
        if (before) await call("ppal-update-clip", update);
        else {
          try { await call("ppal-create-clip", body); } catch (e) {
            if (!(e instanceof LiveToolError)) throw e;
            await call("ppal-update-clip", update); // the slot already holds a clip
          }
        }
      } catch (e) {
        if (!(e instanceof LiveToolError)) throw e;
        notes.push(`${c.name}: ${e.message}`);
        this.slots.delete(key);
        continue;
      }
      this.sceneCount = Math.max(this.sceneCount, c.row + 1);
      clips++;
      const targets = content.envelopes ? content.envelopes.split("\n").map((l) => l.slice(0, l.indexOf(":"))) : [];
      const cleared = (before?.envelopeTargets ?? []).filter((t) => !targets.includes(t));
      const lines = [content.envelopes, ...cleared.map((t) => `${t}:`)].filter(Boolean).join("\n");
      if (lines && this.envelopesOk) {
        try { await call("ppal-update-clip", { path, envelopes: lines }); } catch (e) {
          if (!(e instanceof LiveToolError)) throw e;
          this.envelopesOk = false;
          notes.push(`automation envelopes not written (Producer Pal needs its remote script and Live 12.4+): ${e.message}`);
        }
      }
      this.slots.set(key, { content, envelopeTargets: this.envelopesOk ? targets : [] });
    }

    // Row names, once the rows exist.
    if (plan.rows.some((name, row) => this.rowNames[row] !== name) && has("ppal-update-scene")) {
      try {
        if (this.sceneCount < plan.rows.length && has("ppal-create-scene")) {
          await call("ppal-create-scene", { path: Array.from({ length: plan.rows.length - this.sceneCount }, () => "s+").join(",") });
          this.sceneCount = plan.rows.length;
        }
        for (const [row, name] of plan.rows.entries()) {
          if (this.rowNames[row] === name) continue;
          await call("ppal-update-scene", { path: `s${row}`, name });
          this.rowNames[row] = name;
        }
      } catch (e) {
        if (!(e instanceof LiveToolError)) throw e;
        notes.push(`scene names not set: ${e.message}`);
      }
    }
    return { clips, calls, notes };
  }
}
