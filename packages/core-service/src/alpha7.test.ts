// A project with CIRCUIT-HACKS Alpha 7 data keeps every byte through saving, templates and a pack
// write, and its lane-only patterns are not taken as free. Synthetic data only.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as L from "../../ncs/src/layout.ts";
import { blankProject, withMacro2Lanes } from "../../ncs/src/testing.ts";
import { ProjectService } from "./service.ts";

function desk(bytes: Uint8Array) {
  const home = mkdtempSync(join(tmpdir(), "circuit-desk-alpha7-"));
  const paths = {
    library: join(home, "Card copy"), copies: join(home, "Copies"), exports: join(home, "Exports"), socket: join(home, "s.sock"),
    volumes: join(home, "Volumes"), cardBackups: join(home, "Card backups"), packs: join(home, "Packs"),
  };
  const pack = join(paths.packs, "01_Pack");
  mkdirSync(join(pack, "Sessions"), { recursive: true });
  const original = join(home, "Song.ncs");
  writeFileSync(original, bytes);
  const service = new ProjectService(paths);
  return { paths, pack, service, id: service.openProject(original).id };
}

const same = (file: string, bytes: Uint8Array): boolean => Buffer.from(readFileSync(file)).equals(Buffer.from(bytes));

describe("Alpha 7 projects", () => {
  const bytes = withMacro2Lanes(blankProject("Alpha"), { 1: [[0, 0, 0, 10]] });

  it("keep every byte through save, save a copy, templates and a pack write", () => {
    const { pack, service, id } = desk(bytes);
    const saved = service.save(id).path;
    expect(same(saved, bytes)).toBe(true);
    expect(same(service.saveCopy(id), bytes)).toBe(true);
    const template = service.saveTemplate(id, "Alpha");
    expect(same(template.path, bytes)).toBe(true);
    // A new project from the template differs only in its name.
    const made = new Uint8Array(readFileSync(service.newProject("Alpha", "Alpha").path));
    const unnamed = (b: Uint8Array) => Buffer.from(b.slice().fill(0, L.NAME_AT, L.NAME_AT + L.NAME_LEN));
    expect(unnamed(made).equals(unnamed(bytes))).toBe(true);
    const { token } = service.cardWritePlan(saved, pack, 5);
    service.cardWrite(saved, pack, 5, { confirm: true, token });
    expect(same(join(pack, "Sessions", readdirSync(join(pack, "Sessions"))[0]!), bytes)).toBe(true);
  });

  it("do not duplicate or capture into a pattern that only has Macros 2 lanes", () => {
    const { service, id } = desk(bytes);
    expect(service.nextEmptyPattern(id, "Synth 1", 1)).toBe(3);
    const { pattern } = service.capturePattern(id, "Synth 1", 1, 16, { steps: [{ step: 1, notes: [{ note: 60, velocity: 90, gate: 6, micro: 0 }] }] });
    expect(pattern).toBe(3);
    expect(service.bytes(id)[L.M2L_AT + L.M2L_HEADER + L.M2L_BLOCK]).toBe(10);
    expect(service.summary(id).circuitHacksData.macro2Lanes?.sumMatches).toBe(true);
  });
});
