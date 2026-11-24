// A fake Producer Pal for tests: an MCP server over streamable HTTP on 127.0.0.1 (a free port),
// with the ppal-* tools the link uses, a pretend Live set, and a record of every tool call.
// Never used against a real Live.
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export interface FakeClip { name?: unknown; color?: unknown; length?: unknown; looping?: unknown; notes: string; envelopes?: string }
export interface FakeCall { tool: string; args: Record<string, unknown> }

export interface FakeProducerPal {
  url: string;
  calls: FakeCall[];
  /** Live tracks, in order. */
  tracks: { name: string }[];
  /** Clips by path, "t0/s3". */
  clips: Map<string, FakeClip>;
  scenes: string[];
  close(): Promise<void>;
}

export interface FakeOptions {
  /** Tracks already in the set. */
  tracks?: string[];
  /** Whether ppal-update-clip accepts envelopes (Producer Pal's remote script installed). Default true. */
  envelopes?: boolean;
  /** Tools to leave out (to look like another MCP server). */
  without?: string[];
  /** ppal-connect fails with this message. */
  connectError?: string;
}

const TOOLS = ["ppal-connect", "ppal-read-live-set", "ppal-update-live-set", "ppal-create-track", "ppal-create-clip", "ppal-update-clip", "ppal-delete", "ppal-create-scene", "ppal-update-scene"];

export async function fakeProducerPal(opts: FakeOptions = {}): Promise<FakeProducerPal> {
  const fake: Omit<FakeProducerPal, "url" | "close"> = { calls: [], tracks: (opts.tracks ?? []).map((name) => ({ name })), clips: new Map(), scenes: [] };
  const ok = (text: string): CallToolResult => ({ content: [{ type: "text", text }] });
  const fail = (text: string): CallToolResult => ({ isError: true, content: [{ type: "text", text }] });
  const tools = TOOLS.filter((t) => !opts.without?.includes(t));
  const grow = (row: number): void => { while (fake.scenes.length <= row) fake.scenes.push(""); };
  const slot = (path: unknown): { key: string; row: number } | null => {
    const m = typeof path === "string" ? /^t(\d+)\/s(\d+)$/.exec(path) : null;
    return m && Number(m[1]) < fake.tracks.length ? { key: path as string, row: Number(m[2]) } : null;
  };

  const handle = (tool: string, a: Record<string, unknown>): CallToolResult => {
    switch (tool) {
      case "ppal-connect": return opts.connectError ? fail(opts.connectError) : ok("{connected:true,liveVersion:\"12.3\"}");
      // The compact JS-literal form Producer Pal answers in, with unquoted keys.
      case "ppal-read-live-set": return ok(`{tempo:120,timeSignature:"4/4",sceneCount:${fake.scenes.length},tracks:[${fake.tracks.map((t, i) => `{id:"${i + 10}",type:"midi",name:${JSON.stringify(t.name)}}`).join(",")}]}`);
      case "ppal-update-live-set": return ok("{}");
      case "ppal-create-track": fake.tracks.push({ name: String(a["name"]) }); return ok(`{id:"${fake.tracks.length + 9}",path:"t${fake.tracks.length - 1}"}`);
      case "ppal-create-clip": {
        const s = slot(a["path"]);
        if (!s) return fail(`no clip slot ${String(a["path"])}`);
        if (fake.clips.has(s.key)) return fail(`clip slot ${s.key} already has a clip`);
        grow(s.row);
        fake.clips.set(s.key, { name: a["name"], color: a["color"], length: a["length"], looping: a["looping"], notes: String(a["notes"] ?? "") });
        return ok(`{id:"c1",path:"${s.key}"}`);
      }
      case "ppal-update-clip": {
        const s = slot(a["path"]), c = s ? fake.clips.get(s.key) : undefined;
        if (!s || !c) return fail(`no clip at ${String(a["path"])}`);
        if (a["envelopes"] !== undefined) {
          if (opts.envelopes === false) return fail("envelopes need the Producer Pal remote script");
          c.envelopes = String(a["envelopes"]);
        }
        if (a["preTransforms"] === "delete") c.notes = "";
        if (a["notes"] !== undefined) c.notes = [c.notes, String(a["notes"])].filter(Boolean).join("\n");
        for (const k of ["name", "color", "length", "looping"] as const) if (a[k] !== undefined) c[k] = a[k];
        return ok(`{id:"c1",path:"${s.key}"}`);
      }
      case "ppal-delete": {
        const s = slot(a["path"]);
        if (!s || !fake.clips.has(s.key)) return fail(`nothing to delete at ${String(a["path"])}`);
        fake.clips.delete(s.key);
        return ok("{deleted:1}");
      }
      case "ppal-create-scene": for (const _ of String(a["path"]).split(",")) fake.scenes.push(""); return ok("{}");
      case "ppal-update-scene": {
        const m = /^s(\d+)$/.exec(String(a["path"]));
        if (!m || Number(m[1]) >= fake.scenes.length) return fail(`no scene ${String(a["path"])}`);
        fake.scenes[Number(m[1])] = String(a["name"]);
        return ok("{}");
      }
      default: return fail(`unknown tool ${tool}`);
    }
  };

  const mcp = (): Server => {
    const s = new Server({ name: "producer-pal-fake", version: "0" }, { capabilities: { tools: {} } });
    s.setRequestHandler(ListToolsRequestSchema, () => ({ tools: tools.map((name) => ({ name, inputSchema: { type: "object" as const } })) }));
    s.setRequestHandler(CallToolRequestSchema, (req) => {
      const args = (req.params.arguments ?? {}) as Record<string, unknown>;
      fake.calls.push({ tool: req.params.name, args });
      return tools.includes(req.params.name) ? handle(req.params.name, args) : fail(`unknown tool ${req.params.name}`);
    });
    return s;
  };

  const http: HttpServer = createServer((req, res) => {
    // Stateless: a server and transport per request, as the SDK's stateless example does.
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      const server = mcp();
      res.on("close", () => { void transport.close(); void server.close(); });
      void server.connect(transport).then(() => transport.handleRequest(req, res, raw ? JSON.parse(raw) : undefined));
    });
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", () => resolve()));
  const { port } = http.address() as AddressInfo;
  return {
    ...fake, url: `http://127.0.0.1:${port}/mcp`,
    close: () => new Promise<void>((resolve) => { http.closeAllConnections(); http.close(() => resolve()); }),
  };
}

/** A free local port with nothing listening on it (for the "nothing answers" cases). */
export async function closedPort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", () => resolve()));
  const { port } = s.address() as AddressInfo;
  await new Promise<void>((resolve) => s.close(() => resolve()));
  return port;
}
