// New projects from templates, saving templates, and the write guard around both. Everything
// happens in a temporary folder.
import { initPatchBytes } from "@circuit-desk/patch";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as N from "@circuit-desk/ncs";
import { blankProject } from "../../ncs/src/testing.ts";
import { defaultPaths, UnsafeWriteError } from "./paths.ts";
import { ProjectService } from "./service.ts";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "cd-templates-"));
  const paths = { library: join(root, "Card copy"), copies: join(root, "Copies"), exports: join(root, "Exports"), templates: join(root, "Templates"), socket: join(root, "s") };
  mkdirSync(paths.library, { recursive: true });
  const src = join(paths.library, "Song.ncs");
  const b = blankProject("Song");
  b[N.TEMPO_AT] = 97;
  writeFileSync(src, b);
  return { root, paths, src, svc: new ProjectService(paths) };
}

describe("project templates", () => {
  it("keeps templates under CIRCUIT_DESK_HOME, or where CIRCUIT_DESK_TEMPLATES says", () => {
    expect(defaultPaths({ CIRCUIT_DESK_HOME: "/x/Desk" }).templates).toBe(join("/x/Desk", "Templates"));
    expect(defaultPaths({ CIRCUIT_DESK_HOME: "/x/Desk", CIRCUIT_DESK_TEMPLATES: "/y/T" }).templates).toBe("/y/T");
  });

  it("lists the built-in Blank first, even with no templates folder", () => {
    const { svc } = setup();
    expect(svc.listTemplates()).toEqual([{ name: "Blank", builtIn: true, path: null }]);
  });

  it("makes a blank project as a new file in the copies folder, opens it, and never overwrites", () => {
    const { svc, paths } = setup();
    const a = svc.newProject("Blank", "Idea");
    expect(a.path).toBe(join(paths.copies, "Idea.ncs"));
    const s = svc.summary(a.id);
    expect(s.name.trim()).toBe("Idea");
    expect(s.tempo.value).toBe(120);
    expect(s.tracks.every((t) => t.patternsWithNotes.length === 0)).toBe(true);
    // The bytes are the blank project's, with the name and the default patch in both synths (zeros are silent).
    const init = initPatchBytes();
    const expected = [0, 1].reduce((p, s) => N.writePatch(p, s, init), N.openProject(blankProject()));
    expect(N.changedRanges(N.writeSettings(expected, { name: "Idea" }).bytes, new Uint8Array(readFileSync(a.path)))).toEqual([]);
    const b = svc.newProject("Blank", "Idea");
    expect(b.path).toBe(join(paths.copies, "Idea (2).ncs"));
    expect(svc.newProject().path).toBe(join(paths.copies, "New project.ncs"));
    expect(svc.listCopies().map((l) => [l.pack, l.file])).toEqual([["Copies", "Idea (2).ncs"], ["Copies", "Idea.ncs"], ["Copies", "New project.ncs"]]);
  });

  it("saves an open project, with its edits, as a template, and starts new projects from it", () => {
    const { svc, paths, src } = setup();
    const { id } = svc.openProject(src);
    svc.setSettings(id, { tempo: 133 });
    const t = svc.saveTemplate(id, "House kit");
    expect(t.path).toBe(join(paths.templates, "House kit.ncs"));
    expect(readFileSync(src)[N.TEMPO_AT]).toBe(97); // the original is untouched
    expect(svc.listTemplates().map((x) => x.name)).toEqual(["Blank", "House kit"]);
    expect(() => svc.saveTemplate(id, "House kit")).toThrow(/already exists/);
    expect(() => svc.saveTemplate(id, "blank")).toThrow(/built-in/);
    const n = svc.newProject("House kit");
    expect(n.path).toBe(join(paths.copies, "House kit.ncs"));
    expect(svc.summary(n.id).tempo.value).toBe(133);
    expect(svc.summary(n.id).name.trim()).toBe("Song");
    expect(svc.summary(svc.newProject("House kit", "Track 2").id).name.trim()).toBe("Track 2");
    expect(() => svc.newProject("Missing")).toThrow(/no template "Missing"/);
  });

  it("refuses names that are paths, and template folders on a card or reached through a card's Tracks folder", () => {
    const { svc, src, root, paths } = setup();
    const { id } = svc.openProject(src);
    for (const bad of ["../escape", "a/b", ".hidden", "", "x".repeat(65)]) expect(() => svc.saveTemplate(id, bad)).toThrow(/without folders/);
    expect(() => svc.newProject("Blank", "../../Card copy/Song")).toThrow();
    expect(existsSync(paths.templates)).toBe(false);

    const onCard = new ProjectService({ ...paths, templates: join(root, "Card", "Tracks", "Templates"), copies: join(root, "Card", "Tracks", "Copies") });
    const cardId = onCard.openProject(src).id;
    expect(() => onCard.saveTemplate(cardId, "T")).toThrow(UnsafeWriteError);
    expect(() => onCard.newProject()).toThrow(UnsafeWriteError);
    expect(existsSync(join(root, "Card"))).toBe(false);
  });

  it("lists only valid projects as templates", () => {
    const { svc, paths } = setup();
    mkdirSync(paths.templates, { recursive: true });
    writeFileSync(join(paths.templates, "Broken.ncs"), new Uint8Array([1, 2, 3]));
    writeFileSync(join(paths.templates, "._Litter.ncs"), blankProject());
    writeFileSync(join(paths.templates, "Good.ncs"), blankProject("Good"));
    symlinkSync(join(paths.templates, "Good.ncs"), join(paths.templates, "Link.ncs"));
    expect(svc.listTemplates().map((t) => t.name)).toEqual(["Blank", "Good", "Link"]);
    expect(readdirSync(paths.templates)).toHaveLength(4);
  });
});
