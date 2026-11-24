// A small client for Producer Pal (https://producer-pal.org), the Max for Live device that serves
// MCP over streamable HTTP at http://localhost:3350/mcp while it sits on a track in the open Live
// set. Tool names and arguments are Producer Pal v2.5.0's (src/tools/**/*.def.ts); the client
// pattern follows producer-pal-audio's live.py (initialize, then ppal-connect, then tool calls).
//
// Every network step fails fast: a plain TCP probe of the port first (nothing listening = an
// immediate refusal), then short timeouts on the MCP handshake and on each call.
import { execFile } from "node:child_process";
import { createConnection } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export const DEFAULT_LIVE_URL = "http://localhost:3350/mcp";

/** The tools a push needs; a server without them is not (this) Producer Pal. */
export const REQUIRED_TOOLS = ["ppal-connect", "ppal-read-live-set", "ppal-create-track", "ppal-create-clip", "ppal-update-clip", "ppal-delete"] as const;

/** Where the link stands. */
export type LiveState = "off" | "connecting" | "connected" | "live-not-running" | "producer-pal-not-found" | "error";

export class LiveError extends Error {
  readonly state: LiveState;
  constructor(state: LiveState, message: string) { super(message); this.name = "LiveError"; this.state = state; }
}

/** A tool answered with an error (the call reached Producer Pal). */
export class LiveToolError extends Error {
  readonly tool: string;
  constructor(tool: string, message: string) { super(`${tool}: ${message}`); this.name = "LiveToolError"; this.tool = tool; }
}

export interface ConnectOptions {
  url?: string;
  /** For the port probe and the MCP handshake. Default 1500 ms. */
  connectTimeoutMs?: number;
  /** For each tool call. Default 10 s. */
  callTimeoutMs?: number;
  /** Whether Ableton Live is running, to tell "Live not running" from "Producer Pal not found". */
  isLiveRunning?: () => Promise<boolean>;
}

/** Resolves true when something accepts a TCP connection on the URL's host and port within `ms`. */
export function portOpen(url: string, ms: number): Promise<boolean> {
  const u = new URL(url);
  const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
  const host = u.hostname.replace(/^\[|\]$/g, "");
  return new Promise((resolve) => {
    const s = createConnection({ host, port, autoSelectFamily: true });
    const done = (ok: boolean): void => { clearTimeout(timer); s.destroy(); resolve(ok); };
    const timer = setTimeout(() => done(false), ms);
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

/** Whether an Ableton Live process is running (macOS and Windows process names). Never throws. */
export function liveAppRunning(): Promise<boolean> {
  const [cmd, args] = process.platform === "win32" ? ["tasklist", ["/fo", "csv", "/nh"]] as const : ["ps", ["-axo", "comm="]] as const;
  return new Promise((resolve) => {
    try {
      execFile(cmd, [...args], { timeout: 1000, maxBuffer: 4 << 20 }, (err, out) => resolve(!err && /Ableton Live/i.test(String(out))));
    } catch { resolve(false); }
  });
}

/** The text of a tool result, without Producer Pal's "WARNING: " items, and the warnings. */
export function resultText(r: CallToolResult): { text: string; warnings: string[] } {
  const texts = r.content.flatMap((c) => (c.type === "text" ? [c.text] : []));
  return { text: texts.filter((t) => !t.startsWith("WARNING: ")).join("\n"), warnings: texts.filter((t) => t.startsWith("WARNING: ")).map((t) => t.slice(9)) };
}

/**
 * Parses a Producer Pal result: JSON, or its compact JavaScript literal (unquoted keys,
 * src/shared/compact/compact-serializer.ts). Returns undefined when it is neither.
 */
export function parseResult(text: string): unknown {
  try { return JSON.parse(text); } catch { /* compact form */ }
  let out = "", i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\"") {
      let j = i + 1;
      while (j < text.length && text[j] !== "\"") j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1); i = j + 1; continue;
    }
    const key = /^[$A-Z_a-z][\w$]*(?=:)|^\d+(?=:)/.exec(text.slice(i));
    const prev = out.trimEnd().at(-1);
    if (key && (prev === "{" || prev === ",")) { out += JSON.stringify(key[0]); i += key[0].length; continue; }
    out += ch; i++;
  }
  try { return JSON.parse(out); } catch { return undefined; }
}

/** A connection to Producer Pal. */
export class ProducerPal {
  readonly url: string;
  readonly tools: readonly string[];
  private readonly client: Client;
  private readonly callTimeoutMs: number;

  private constructor(url: string, client: Client, tools: readonly string[], callTimeoutMs: number) {
    this.url = url; this.client = client; this.tools = tools; this.callTimeoutMs = callTimeoutMs;
  }

  /**
   * Connects and runs ppal-connect. Throws LiveError: live-not-running (nothing on the port and no
   * Live process), producer-pal-not-found (Live runs but nothing answers, or the server is not
   * Producer Pal), error (Producer Pal answered but could not connect to Live).
   */
  static async connect(opts: ConnectOptions = {}): Promise<ProducerPal> {
    const url = opts.url ?? DEFAULT_LIVE_URL, ms = opts.connectTimeoutMs ?? 1500;
    if (!(await portOpen(url, ms))) {
      const live = await (opts.isLiveRunning ?? liveAppRunning)();
      throw live
        ? new LiveError("producer-pal-not-found", `Producer Pal not found: Live is running but nothing answers at ${url}. Put the Producer Pal device on a track in the set.`)
        : new LiveError("live-not-running", `Live is not running (nothing answers at ${url}).`);
    }
    const signal = (): AbortSignal => AbortSignal.timeout(ms);
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1 },
      // The handshake gets the short timeout; tool calls get theirs from the SDK's request timeout.
      fetch: (input, init) => fetch(input, { ...init, signal: init?.signal ?? signal() }),
    });
    const client = new Client({ name: "circuit-desk", version: "0.1.0" });
    let tools: string[];
    try {
      await client.connect(transport, { timeout: ms });
      tools = (await client.listTools(undefined, { timeout: ms })).tools.map((t) => t.name);
    } catch (e) {
      await client.close().catch(() => {});
      throw new LiveError("producer-pal-not-found", `Producer Pal not found: something answers at ${url}, but not as an MCP server (${(e as Error).message}).`);
    }
    const missing = REQUIRED_TOOLS.filter((t) => !tools.includes(t));
    if (missing.length) {
      await client.close().catch(() => {});
      throw new LiveError("producer-pal-not-found", `Producer Pal not found: the MCP server at ${url} has no ${missing.join(", ")}.`);
    }
    const pp = new ProducerPal(url, client, tools, opts.callTimeoutMs ?? 10_000);
    try { await pp.call("ppal-connect", {}); } catch (e) {
      await pp.close();
      throw new LiveError("error", `Producer Pal could not connect to Live: ${(e as Error).message}`);
    }
    return pp;
  }

  /** Calls a tool; its text result, or LiveToolError when the tool reports an error. */
  async call(tool: string, args: Record<string, unknown>): Promise<string> {
    const r = (await this.client.callTool({ name: tool, arguments: args }, undefined, { timeout: this.callTimeoutMs })) as CallToolResult;
    const { text } = resultText(r);
    if (r.isError) throw new LiveToolError(tool, text.slice(0, 500));
    return text;
  }

  async close(): Promise<void> { await this.client.close().catch(() => {}); }
}
