// Save in place: never the opened original, always the same copy afterwards, and the copy keeps its pack.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { blankProject } from "../../ncs/src/testing.ts";
import { ProjectService } from "./service.ts";

function desk() {
  const home = mkdtempSync(join(tmpdir(), "circuit-desk-save-"));
  const pack = join(home, "Card copy", "Tracks", "01_Pack");
  mkdirSync(join(pack, "Sessions"), { recursive: true });
  mkdirSync(join(pack, "PCM"));
  writeFileSync(join(pack, "PCM", "00_Kick.wav"), new Uint8Array(44));
  const original = join(pack, "Sessions", "01_Song.ncs");
  const bytes = blankProject("My Song");
  writeFileSync(original, bytes);
  const paths = { library: join(home, "Card copy"), copies: join(home, "Copies"), exports: join(home, "Exports"), socket: join(home, "s.sock") };
  return { paths, original, bytes, service: new ProjectService(paths) };
}

describe("save", () => {
  it("makes one copy of an outside file, then overwrites that copy", () => {
    const { paths, original, bytes, service } = desk();
    const { id } = service.openProject(original);
    expect(service.summary(id).unsaved).toBe(false);
    service.setSettings(id, { tempo: 99 });
    expect(service.summary(id).unsaved).toBe(true);
    const first = service.save(id);
    expect(first).toEqual({ path: join(paths.copies, "My Song.ncs"), created: true });
    expect(service.summary(id)).toMatchObject({ path: first.path, unsaved: false });
    service.setSettings(id, { tempo: 101 });
    expect(service.save(id)).toEqual({ path: first.path, created: false });
    expect(readdirSync(paths.copies).filter((f) => f.endsWith(".ncs"))).toEqual(["My Song.ncs"]);
    expect(Buffer.from(readFileSync(original)).equals(Buffer.from(bytes))).toBe(true);
    const later = new ProjectService(paths);
    expect(later.summary(later.openProject(first.path).id).tempo.value).toBe(101);
    expect(existsSync(`${first.path}.saving`)).toBe(false);
  });

  it("keeps the pack's samples after the copy is reopened", () => {
    const { paths, original, service } = desk();
    const { path } = service.save(service.openProject(original).id);
    const later = new ProjectService(paths);
    expect(later.packSamples(later.openProject(path).id).samples.map((s) => s.name)).toEqual(["Kick"]);
    expect(later.listCopies().map((c) => c.file)).toEqual(["My Song.ncs"]);
  });

  it("refuses to overwrite a copy that changed on disk", () => {
    const { original, service } = desk();
    const { id } = service.openProject(original);
    const { path } = service.save(id);
    writeFileSync(path, blankProject("Elsewhere"));
    service.setSettings(id, { tempo: 99 });
    expect(() => service.save(id)).toThrow(/changed on disk/);
  });
});
