// Backup and restore of own-synth patches on synthetic packs and projects in a temporary folder.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as N from "@circuit-desk/ncs";
import * as P from "@circuit-desk/patch";
import { blankProject } from "../../ncs/src/testing.ts";
import { ProjectService } from "./service.ts";

const pad = (name: string): Uint8Array => {
  const p = P.parseOwnPatch(P.initOwnPatchBytes())!;
  p.name = name;
  return P.buildOwnPatch(p);
};
const bank = (...own: [number, Uint8Array][]): Uint8Array => {
  let b: Uint8Array = new Uint8Array(7 * P.RECORD + P.PATCH_SIZE).fill(0xff);
  for (let r = 0; r < 8; r++) b.fill(r + 1, r * P.RECORD, r * P.RECORD + P.PATCH_SIZE);
  for (const [r, p] of own) b = P.putBankSlot(b, r, p, null);
  return b;
};

function setup() {
  const root = mkdtempSync(join(tmpdir(), "cd-own-"));
  const paths = {
    library: join(root, "library"), copies: join(root, "copies"), exports: join(root, "exports"), socket: join(root, "s"),
    volumes: join(root, "Volumes"), cardBackups: join(root, "Card backups"), packs: join(root, "Packs"),
  };
  const copy = join(root, "Card copy");
  const source = join(copy, "Tracks", "03_Mine");
  mkdirSync(join(source, "Patches"), { recursive: true });
  mkdirSync(join(source, "Sessions"));
  writeFileSync(join(source, "Patches", "00_PATCHBANK.cpb"), bank([0, pad("Bass")], [2, pad("Lead")]));
  writeFileSync(join(source, "Patches", "01_PATCHBANK.cpb"), bank([1, pad("Pad")]));
  writeFileSync(join(source, "Patches", "._00_PATCHBANK.cpb"), new Uint8Array([1]));
  const project = N.writeOwnSynth(N.openProject(blankProject("Song")), 1, pad("Saved"), null);
  writeFileSync(join(source, "Sessions", "00_Song.ncs"), project.bytes);
  const target = join(paths.packs, "04_Target");
  mkdirSync(join(target, "Patches"), { recursive: true });
  writeFileSync(join(target, "Patches", "00_PATCHBANK.cpb"), bank([2, pad("Other")]));
  const svc = new ProjectService(paths, { volumeProbe: () => ({ removable: true, fsType: "msdos", note: "test" }) });
  const bankNow = (): Uint8Array => new Uint8Array(readFileSync(join(target, "Patches", "00_PATCHBANK.cpb")));
  const name = (slot: number): string => P.bankOwnPatch(bankNow(), slot)?.patch.name ?? "";
  return { root, paths, copy, source, target, svc, bankNow, name };
}

describe("own-synth backup", () => {
  it("takes every pack slot and project synth of a card copy, reading only", () => {
    const { svc, copy, source, paths } = setup();
    const before = readFileSync(join(source, "Patches", "00_PATCHBANK.cpb"));
    const r = svc.ownSynthBackup(copy);
    expect(r.patches.map((p) => [p.where, p.name])).toEqual([
      ["03_Mine slot 0", "Bass"], ["03_Mine slot 2", "Lead"], ["03_Mine slot 9", "Pad"], ["03_Mine/00_Song.ncs MIDI 2", "Saved"],
    ]);
    expect(r.warnings).toEqual([]);
    expect(r.path!.startsWith(join(paths.exports, "Own synth"))).toBe(true);
    expect(svc.ownSynthBackupList(r.path!).patches).toEqual(r.patches);
    expect(readFileSync(join(source, "Patches", "00_PATCHBANK.cpb"))).toEqual(before);
    // A second backup never overwrites the first.
    expect(svc.ownSynthBackup(copy).path).not.toBe(r.path);
  });

  it("reads a folder of downloaded projects", () => {
    const { svc, source } = setup();
    const r = svc.ownSynthBackup(join(source, "Sessions"));
    expect(r.patches.map((p) => p.where)).toEqual(["00_Song.ncs MIDI 2"]);
  });

  it("writes nothing when there is no patch, and refuses a folder with neither banks nor projects", () => {
    const { svc, root, paths } = setup();
    const empty = join(root, "05_Empty");
    mkdirSync(join(empty, "Patches"), { recursive: true });
    writeFileSync(join(empty, "Patches", "00_PATCHBANK.cpb"), bank());
    expect(svc.ownSynthBackup(empty).path).toBeNull();
    expect(() => readdirSync(join(paths.exports, "Own synth"))).toThrow();
    mkdirSync(join(root, "nothing"));
    expect(() => svc.ownSynthBackup(join(root, "nothing"))).toThrow(/no patch banks/);
  });
});

describe("own-synth restore", () => {
  it("plans without writing, skips occupied and missing slots, and keeps the synth patches", () => {
    const { svc, copy, target, bankNow, name } = setup();
    const file = svc.ownSynthBackup(copy).path!;
    const before = bankNow();
    const plan = svc.ownSynthRestorePlan(file, target);
    expect(plan.slots.map((s) => [s.slot, s.action])).toEqual([[0, "write"], [2, "skipped"], [9, "skipped"]]);
    expect(plan.slots[2]!.why).toMatch(/no bank 1/);
    expect(bankNow()).toEqual(before);

    expect(() => svc.ownSynthRestore(file, target, { confirm: true, token: "wrong" })).toThrow(/changed since the plan/);
    const done = svc.ownSynthRestore(file, target, { confirm: true, token: plan.token });
    expect(done.written).toHaveLength(1);
    expect([name(0), name(2)]).toEqual(["Bass", "Other"]);
    for (let r = 0; r < 8; r++) expect(bankNow().subarray(r * P.RECORD, r * P.RECORD + P.PATCH_SIZE)).toEqual(before.subarray(r * P.RECORD, r * P.RECORD + P.PATCH_SIZE));

    // The card tools' restore undoes it.
    const id = svc.cardBackups()[0]!.id;
    svc.cardRestore(id, { confirm: true, token: svc.cardRestorePlan(id).token });
    expect(bankNow()).toEqual(before);
  });

  it("replaces only when asked, and puts one project patch in a chosen slot", () => {
    const { svc, copy, target, name } = setup();
    const file = svc.ownSynthBackup(copy).path!;
    const replace = { slots: [2], replace: true };
    expect(svc.ownSynthRestorePlan(file, target, replace).slots[0]!.action).toBe("replace");
    svc.ownSynthRestore(file, target, { ...replace, confirm: true, token: svc.ownSynthRestorePlan(file, target, replace).token });
    expect(name(2)).toBe("Lead");
    expect(svc.ownSynthRestorePlan(file, target, replace).slots[0]!.action).toBe("unchanged");
    expect(() => svc.ownSynthRestore(file, target, { ...replace, confirm: true, token: svc.ownSynthRestorePlan(file, target, replace).token })).toThrow(/nothing to restore/);

    const one = { entry: 3, toSlot: 7 };
    svc.ownSynthRestore(file, target, { ...one, confirm: true, token: svc.ownSynthRestorePlan(file, target, one).token });
    expect(name(7)).toBe("Saved");
    expect(() => svc.ownSynthRestorePlan(file, target, { entry: 3 })).toThrow(/both/);
    expect(() => svc.ownSynthRestorePlan(file, target, { slots: [5] })).toThrow(/no patch in slot 5/);
  });

  it("never writes a card or the folder backed up", () => {
    const { svc, copy, source, paths } = setup();
    const file = svc.ownSynthBackup(copy).path!;
    expect(() => svc.ownSynthRestorePlan(file, source)).toThrow(/refusing/);
    const card = join(paths.volumes, "CARD", "Tracks", "02_Pack");
    mkdirSync(join(card, "Patches"), { recursive: true });
    writeFileSync(join(card, "Patches", "00_PATCHBANK.cpb"), bank());
    expect(() => svc.ownSynthRestorePlan(file, card)).toThrow(/only into a local pack copy/);
  });

  it("loads a backed-up patch into a project as one undoable edit", () => {
    const { svc, copy, source } = setup();
    const file = svc.ownSynthBackup(copy).path!;
    const { id } = svc.openProject(join(source, "Sessions", "00_Song.ncs"));
    expect(svc.loadOwnSynthBackup(id, 1, file, 0).length).toBeGreaterThan(0);
    expect(svc.getOwnSynth(id, 1)!.name).toBe("Bass");
    expect(svc.undo(id)).toBe(true);
    expect(svc.getOwnSynth(id, 1)).toBeNull();
    expect(() => svc.loadOwnSynthBackup(id, 1, file, 99)).toThrow(/no patch 99/);
  });
});
