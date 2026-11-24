// The card tools through a real MCP client, on a fake volumes root in a temporary folder (never /Volumes).
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ProjectService } from "@circuit-desk/core-service";
import { blankProject } from "../../ncs/src/testing.ts";
import { createServer } from "./server.ts";

const root = mkdtempSync(join(tmpdir(), "circuit-desk-mcp-card-"));
const paths = { library: join(root, "library"), copies: join(root, "copies"), exports: join(root, "exports"), socket: join(root, "no-app.sock"), volumes: join(root, "Volumes"), cardBackups: join(root, "Card backups"), packs: join(root, "Packs") };
const pack = join(paths.volumes, "CARD", "Tracks", "02_Pack");
const source = join(paths.copies, "Tune.ncs");
let client: Client;

beforeAll(async () => {
  mkdirSync(join(pack, "Sessions"), { recursive: true });
  mkdirSync(join(pack, "PCM"));
  mkdirSync(paths.copies);
  writeFileSync(source, blankProject("Tune"));
  writeFileSync(join(pack, "Sessions", "03_Was.ncs"), blankProject("Was"));
  const server = createServer(new ProjectService(paths, { volumeProbe: () => ({ removable: true, fsType: "msdos", note: "test" }) }), { socket: null });
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
});
afterAll(async () => { await client.close(); });

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ error: boolean; text: string; json: unknown }> {
  const r = (await client.callTool({ name, arguments: args })) as CallToolResult;
  const text = r.content.map((c) => (c.type === "text" ? c.text : "")).join("");
  let json: unknown = null;
  try { json = JSON.parse(text); } catch { /* error messages are plain text */ }
  return { error: r.isError === true, text, json };
}

describe("card tools", () => {
  it("are listed; the write tools are marked destructive and need confirm and a token", async () => {
    const { tools } = await client.listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));
    for (const n of ["card_list", "card_write_plan", "card_write", "sample_import_plan", "sample_import", "card_backups", "card_restore_plan", "card_restore", "copy_pack_local"]) expect(byName.has(n)).toBe(true);
    for (const n of ["card_write", "sample_import", "card_restore"]) {
      const t = byName.get(n)!;
      expect(t.annotations?.destructiveHint).toBe(true);
      expect(t.inputSchema.required).toEqual(expect.arrayContaining(["confirm", "token"]));
    }
    for (const n of ["card_list", "card_write_plan", "sample_import_plan", "card_restore_plan", "card_backups"]) expect(byName.get(n)!.annotations?.readOnlyHint).toBe(true);
  });

  it("plans, refuses to write without confirm, writes with it, and restores", async () => {
    const list = (await call("card_list")).json as { cards: { name: string; packs: { folder: string; writable: boolean }[] }[] };
    expect(list.cards[0]).toMatchObject({ name: "CARD", packs: [{ folder: "02_Pack", writable: true }] });
    const plan = (await call("card_write_plan", { source, pack, slot: 3 })).json as { token: string; file: string; removes: string[] };
    expect(plan.file).toBe("03_Tune.ncs");
    expect(plan.removes).toHaveLength(1);
    expect(readdirSync(join(pack, "Sessions"))).toEqual(["03_Was.ncs"]);

    const noConfirm = await call("card_write", { source, pack, slot: 3, token: plan.token });
    expect(noConfirm.error).toBe(true);
    const falseConfirm = await call("card_write", { source, pack, slot: 3, token: plan.token, confirm: false });
    expect(falseConfirm.error).toBe(true);
    expect(readdirSync(join(pack, "Sessions"))).toEqual(["03_Was.ncs"]);

    const done = await call("card_write", { source, pack, slot: 3, token: plan.token, confirm: true });
    expect(done.error).toBe(false);
    expect(readdirSync(join(pack, "Sessions"))).toEqual(["03_Tune.ncs"]);
    expect(readFileSync(join(pack, "Sessions", "03_Tune.ncs")).equals(readFileSync(source))).toBe(true);

    const backups = (await call("card_backups")).json as { id: string }[];
    const rp = (await call("card_restore_plan", { backup: backups[0]!.id })).json as { token: string };
    await call("card_restore", { backup: backups[0]!.id, token: rp.token, confirm: true });
    expect(readdirSync(join(pack, "Sessions"))).toEqual(["03_Was.ncs"]);
    expect(existsSync(paths.cardBackups)).toBe(true);
  });
});
