// Card write-back, on a fake volumes root in a temporary folder. Nothing here
// touches /Volumes: every service gets its own temporary `volumes`, and the probe is injected.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { blankProject } from "../../ncs/src/testing.ts";
import type { VolumeProbe } from "./card.ts";
import { ProjectService } from "./service.ts";

const removable: VolumeProbe = () => ({ removable: true, fsType: "msdos", note: "test: removable" });

function setup(opts: { probe?: VolumeProbe; afterCardWrite?: (p: string) => void } = {}) {
  const root = mkdtempSync(join(tmpdir(), "cd-card-"));
  const volumes = join(root, "Volumes");
  const card = join(volumes, "CIRCUIT");
  const pack = join(card, "Tracks", "03_My Pack");
  mkdirSync(join(pack, "Sessions"), { recursive: true });
  mkdirSync(join(pack, "PCM"));
  mkdirSync(join(card, "Tracks", "00_First", "Sessions"), { recursive: true });
  mkdirSync(join(volumes, "Not a card")); // no Tracks folder
  symlinkSync("/", join(volumes, "Macintosh HD")); // the boot volume, as macOS mounts it
  const paths = { library: join(root, "lib"), copies: join(root, "copies"), exports: join(root, "exports"), socket: join(root, "s"), volumes, cardBackups: join(root, "Card backups"), packs: join(root, "Packs") };
  mkdirSync(paths.copies);
  const svc = new ProjectService(paths, { volumeProbe: opts.probe ?? removable, ...(opts.afterCardWrite ? { afterCardWrite: opts.afterCardWrite } : {}) });
  const source = join(paths.copies, "Song 2026.ncs");
  writeFileSync(source, blankProject("New Song"));
  return { root, volumes, card, pack, paths, svc, source };
}

const files = (d: string): string[] => readdirSync(d).sort();

describe("card: listing", () => {
  it("lists cards with a Tracks folder, never the boot volume, and says which packs may be written", () => {
    const { svc, pack } = setup();
    const r = svc.cards();
    expect(r.cards.map((c) => c.name)).toEqual(["CIRCUIT"]);
    const packs = r.cards[0]!.packs;
    expect(packs.map((p) => [p.folder, p.writable])).toEqual([["00_First", false], ["03_My Pack", true]]);
    expect(packs[0]!.why).toMatch(/pack 00/);
    writeFileSync(join(pack, "Sessions", "05_Old.ncs"), blankProject("Old"));
    expect(svc.cardSlots(pack).sessions).toEqual([{ slot: 5, file: "05_Old.ncs", name: "Old", size: blankProject().length }]);
  });

  it("refuses a volume that is not removable", () => {
    const { svc, source, pack } = setup({ probe: () => ({ removable: false, fsType: "apfs", note: "internal disk" }) });
    expect(svc.cards().cards[0]!.packs.every((p) => !p.writable)).toBe(true);
    expect(() => svc.cardWritePlan(source, pack, 1)).toThrow(/not removable media/);
  });
});

describe("card: writing a project", () => {
  it("plans first, then writes only with confirm and the plan's token, and verifies the bytes", () => {
    const { svc, source, pack, paths } = setup();
    const plan = svc.cardWritePlan(source, pack, 7);
    expect(plan.file).toBe("07_New Song.ncs");
    expect(plan.writes).toEqual([expect.objectContaining({ path: expect.stringMatching(/Sessions\/07_New Song\.ncs$/), replaces: false })]);
    expect(plan.backups).toEqual([]);
    expect(files(join(pack, "Sessions"))).toEqual([]); // the plan wrote nothing
    expect(() => svc.cardWrite(source, pack, 7, { confirm: false as unknown as true, token: plan.token })).toThrow(/confirm: true/);
    expect(() => svc.cardWrite(source, pack, 7, { confirm: true, token: "nope" })).toThrow(/changed since the plan/);
    expect(files(join(pack, "Sessions"))).toEqual([]);
    const done = svc.cardWrite(source, pack, 7, { confirm: true, token: plan.token });
    expect(done.written).toEqual([expect.objectContaining({ verified: true })]);
    expect(readFileSync(join(pack, "Sessions", "07_New Song.ncs")).equals(readFileSync(source))).toBe(true);
    // No temporary file and nothing else left in the pack.
    expect(files(join(pack, "Sessions"))).toEqual(["07_New Song.ncs"]);
    expect(done.backup.startsWith(paths.cardBackups)).toBe(true);
    const manifest = JSON.parse(readFileSync(join(done.backup, "manifest.json"), "utf8"));
    expect(manifest).toMatchObject({ action: "write-project", complete: true, entries: [], written: [{ rel: "Tracks/03_My Pack/Sessions/07_New Song.ncs" }] });
  });

  it("backs up what it replaces, removes other files of the slot, and restores them", () => {
    const { svc, source, pack } = setup();
    const old = blankProject("Old Song"); old[100] = 42;
    writeFileSync(join(pack, "Sessions", "05_Old Song.ncs"), old);
    writeFileSync(join(pack, "Sessions", "06_Keep.ncs"), blankProject("Keep"));
    const plan = svc.cardWritePlan(source, pack, 5);
    expect(plan.backups.map((b) => b.path.split("/").pop())).toEqual(["05_Old Song.ncs"]);
    expect(plan.removes).toEqual([expect.stringMatching(/05_Old Song\.ncs$/)]);
    const done = svc.cardWrite(source, pack, 5, { confirm: true, token: plan.token });
    expect(files(join(pack, "Sessions"))).toEqual(["05_New Song.ncs", "06_Keep.ncs"]);
    // The backup is outside the card, a byte-exact copy, in a folder shaped like the pack (no "Tracks").
    const backup = join(done.backup, "03_My Pack", "Sessions", "05_Old Song.ncs");
    expect(readFileSync(backup).equals(Buffer.from(old))).toBe(true);
    expect(svc.cardBackups()[0]).toMatchObject({ action: "write-project", files: ["Tracks/03_My Pack/Sessions/05_Old Song.ncs"] });

    const id = svc.cardBackups()[0]!.id;
    const rp = svc.cardRestorePlan(id);
    expect(rp.writes.map((w) => w.path)).toEqual([expect.stringMatching(/05_Old Song\.ncs$/)]);
    expect(rp.removes).toEqual([expect.stringMatching(/05_New Song\.ncs$/)]);
    expect(() => svc.cardRestore(id, { confirm: undefined as unknown as true, token: rp.token })).toThrow(/confirm/);
    const restored = svc.cardRestore(id, { confirm: true, token: rp.token });
    expect(files(join(pack, "Sessions"))).toEqual(["05_Old Song.ncs", "06_Keep.ncs"]);
    expect(readFileSync(join(pack, "Sessions", "05_Old Song.ncs")).equals(Buffer.from(old))).toBe(true);
    // The restore kept its own backup of what it removed, so it can be undone too.
    expect(existsSync(join(restored.backup, "03_My Pack", "Sessions", "05_New Song.ncs"))).toBe(true);
  });

  it("refuses when the card changed between the plan and the write", () => {
    const { svc, source, pack } = setup();
    writeFileSync(join(pack, "Sessions", "02_A.ncs"), blankProject("A"));
    const plan = svc.cardWritePlan(source, pack, 2);
    writeFileSync(join(pack, "Sessions", "02_A.ncs"), blankProject("A, edited on the device"));
    expect(() => svc.cardWrite(source, pack, 2, { confirm: true, token: plan.token })).toThrow(/changed since the plan/);
    expect(files(join(pack, "Sessions"))).toEqual(["02_A.ncs"]);
  });

  it("removes AppleDouble and .DS_Store files that appear during the write, and keeps ones already there", () => {
    const { svc, source, pack } = setup({ afterCardWrite: (p) => { writeFileSync(join(p, "..", `._${p.split("/").pop()!}`), "x"); writeFileSync(join(p, "..", "..", ".DS_Store"), "x"); } });
    writeFileSync(join(pack, "Sessions", "._09_Before.ncs"), "user's");
    const plan = svc.cardWritePlan(source, pack, 1);
    expect(plan.junkBefore).toEqual([expect.stringMatching(/\._09_Before\.ncs$/)]);
    const done = svc.cardWrite(source, pack, 1, { confirm: true, token: plan.token });
    expect(done.cleaned.map((p) => p.split("/").pop())).toEqual(expect.arrayContaining(["._01_New Song.ncs", ".DS_Store"]));
    expect(files(join(pack, "Sessions"))).toEqual(["._09_Before.ncs", "01_New Song.ncs"]);
    expect(files(pack)).toEqual(["PCM", "Sessions"]);
  });

  it("refuses anything that is not a pack on a card, and files that are not projects", () => {
    const { svc, source, card, volumes, root, paths } = setup();
    const elsewhere = join(root, "elsewhere", "Tracks", "03_X");
    mkdirSync(join(elsewhere, "Sessions"), { recursive: true });
    expect(() => svc.cardWritePlan(source, elsewhere, 1)).toThrow(/only on a card/);
    mkdirSync(join(card, "Other", "03_X", "Sessions"), { recursive: true });
    expect(() => svc.cardWritePlan(source, join(card, "Other", "03_X"), 1)).toThrow(/Tracks\/NN_Pack/);
    symlinkSync(elsewhere, join(card, "Tracks", "04_Link"));
    expect(() => svc.cardWritePlan(source, join(card, "Tracks", "04_Link"), 1)).toThrow(/refusing/);
    expect(() => svc.cardWritePlan(source, join(card, "Tracks", "00_First"), 1)).toThrow(/pack 00/);
    expect(() => svc.cardWritePlan(source, join(volumes, "Macintosh HD", "Tracks", "03_X"), 1)).toThrow();
    expect(() => svc.cardWritePlan(source, join(card, "Tracks", "03_My Pack"), 64)).toThrow(/0–63/);
    const junk = join(paths.copies, "junk.ncs");
    writeFileSync(junk, new Uint8Array(100));
    expect(() => svc.cardWritePlan(junk, join(card, "Tracks", "03_My Pack"), 1)).toThrow(/not a Circuit Tracks project/);
    expect(files(join(card, "Tracks", "03_My Pack", "Sessions"))).toEqual([]);
  });

  it("warns about a stray file that would take the slot, and removes it after backing it up", () => {
    const { svc, source, pack } = setup();
    writeFileSync(join(pack, "Sessions", "04_notes.bak"), "x");
    const plan = svc.cardWritePlan(source, pack, 4);
    expect(plan.warnings.join(" ")).toMatch(/04_notes\.bak.*may take it for this slot/);
    svc.cardWrite(source, pack, 4, { confirm: true, token: plan.token });
    expect(files(join(pack, "Sessions"))).toEqual(["04_New Song.ncs"]);
  });

  it("is off when no volumes root is set up", () => {
    const root = mkdtempSync(join(tmpdir(), "cd-nocard-"));
    const svc = new ProjectService({ library: root, copies: root, exports: root, socket: join(root, "s") });
    expect(() => svc.cards()).toThrow(/not set up/);
  });
});
