// The Live link through the service and the MCP tools, against a fake Producer Pal on a test
// port (packages/live testing.ts). No real Live is contacted.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { dispatch, ProjectService } from "@circuit-desk/core-service";
import { closedPort, fakeProducerPal, type FakeProducerPal } from "../../live/src/testing.ts";
import { blankProject } from "../../ncs/src/testing.ts";
import { createServer } from "./server.ts";

const root = mkdtempSync(join(tmpdir(), "cd-live-"));
const paths = { library: join(root, "lib"), copies: join(root, "copies"), exports: join(root, "exports"), socket: join(root, "none.sock") };
mkdirSync(paths.library, { recursive: true });
const file = join(paths.library, "01_Live.ncs");
writeFileSync(file, blankProject("Live"));

async function mcp(service: ProjectService): Promise<(name: string, args?: Record<string, unknown>) => Promise<{ error: boolean; json: unknown; text: string }>> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: "t", version: "0" });
  await Promise.all([createServer(service, { socket: null }).connect(a), c.connect(b)]);
  return async (name, args = {}) => {
    const r = (await c.callTool({ name, arguments: args })) as CallToolResult;
    const text = r.content.map((x) => (x.type === "text" ? x.text : "")).join("");
    let json: unknown = null;
    try { json = JSON.parse(text); } catch { /* plain text */ }
    return { error: r.isError === true, json, text };
  };
}

const until = async (f: () => boolean, ms = 1000): Promise<number> => {
  const t0 = Date.now();
  while (!f() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 10));
  return Date.now() - t0;
};

describe("Live link through the service and MCP", () => {
  let fake: FakeProducerPal | null = null;
  afterEach(async () => { await fake?.close(); fake = null; });

  it("pushes on request, follows edits, undo and redo while on, and stops when off", async () => {
    fake = await fakeProducerPal({ tracks: ["Synth 1"] });
    const service = new ProjectService(paths, { live: { url: fake.url, debounceMs: 50 } });
    const call = await mcp(service);
    const { id } = service.openProject(file);
    expect((await call("live_status")).json).toMatchObject({ state: "off", project: null, url: fake.url });

    // A blank project: nothing to push but the row names.
    expect((await call("push_to_live", { project: id })).json).toMatchObject({ state: "connected" });
    expect(fake.clips.size).toBe(0);

    expect((await call("live_link", { project: id, on: true })).json).toMatchObject({ state: "connected", project: id });
    fake.calls.length = 0;
    await call("set_steps", { project: id, track: "Synth 1", pattern: 1, steps: [{ step: 1, notes: [{ note: 60, velocity: 100, gate: 6 }] }] });
    const took = await until(() => fake!.clips.get("t0/s1")?.notes === "v100 n/16 C3 1|1");
    expect(took).toBeLessThan(1000);
    expect(fake.clips.get("t0/s0")?.name).toBe("Synth 1 · Current chains");

    await call("undo", { project: id });
    await until(() => !fake!.clips.has("t0/s1"));
    expect(fake.clips.has("t0/s1")).toBe(false);
    await call("redo", { project: id });
    await until(() => fake!.clips.has("t0/s1"));
    expect(fake.clips.has("t0/s1")).toBe(true);

    expect((await call("live_link", { project: id, on: false })).json).toMatchObject({ state: "off", project: null });
    fake.calls.length = 0;
    await call("set_steps", { project: id, track: "Synth 1", pattern: 2, steps: [{ step: 1, notes: [{ note: 62, velocity: 100, gate: 6 }] }] });
    await new Promise((r) => setTimeout(r, 150));
    expect(fake.calls).toEqual([]);
  });

  it("is served to the window and the socket, and reports a missing Live without failing", async () => {
    const service = new ProjectService(paths, { live: { url: `http://127.0.0.1:${await closedPort()}/mcp`, isLiveRunning: async () => false } });
    const { id } = service.openProject(file);
    const t0 = Date.now();
    const r = await dispatch(service, "setLiveLink", [id, true]);
    expect(r).toMatchObject({ ok: true, value: { state: "live-not-running", project: id } });
    expect(Date.now() - t0).toBeLessThan(1000);
    // Edits still work, and each one retries quickly and harmlessly.
    expect(await dispatch(service, "setSteps", [id, "Synth 1", 1, [{ step: 1, notes: [{ note: 60, velocity: 100, gate: 6, micro: 0 }] }]])).toMatchObject({ ok: true });
    expect(await dispatch(service, "liveStatus", [])).toMatchObject({ ok: true, value: { project: id } });
    expect(await dispatch(service, "setLiveLink", [id, false])).toMatchObject({ ok: true, value: { state: "off" } });
    expect(await dispatch(service, "setLiveLink", ["p99", true])).toMatchObject({ ok: false });
  });
});
