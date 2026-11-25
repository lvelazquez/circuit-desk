import { describe, expect, it } from "vitest";
import { RECORD } from "./bank.ts";
import { PATCH_SIZE } from "./format.ts";
import { bankSlotData, ownBackupEntry, parseOwnBackup, putBankSlot, serializeOwnBackup, type OwnBackup } from "./ownbackup.ts";
import { FM8_EXT0, FM8_PARAMS, FM8_REC_LEN, fm8RecordBytes, initOwnPatchBytes, OWN_PAD_LEN } from "./ownsynth.ts";

/** A synthetic bank of `records` records with no padding on the last, patch bytes marked by record. */
const bank = (records = 8): Uint8Array => {
  const b = new Uint8Array((records - 1) * RECORD + PATCH_SIZE).fill(0xff);
  for (let r = 0; r < records; r++) b.fill(r + 1, r * RECORD, r * RECORD + PATCH_SIZE);
  return b;
};
const fm8 = fm8RecordBytes(new Array<number>(FM8_PARAMS).fill(3));
const patches = (b: Uint8Array): number[][] => Array.from({ length: 8 }, (_, r) => Array.from(b.subarray(r * RECORD, r * RECORD + PATCH_SIZE)));

describe("a bank's own-synth slot", () => {
  it("is empty in a stock bank, the last record's too", () => {
    expect(bankSlotData(bank(), 0)).toMatchObject({ padding: "empty", hasPatch: true, fm8: null });
    expect(bankSlotData(bank(), 7)).toMatchObject({ padding: "none", hasPatch: true });
    expect(bankSlotData(bank(2), 5)).toMatchObject({ padding: "none", hasPatch: false });
  });

  it("takes a record and its FM record without touching any synth patch", () => {
    const before = bank();
    const after = putBankSlot(before, 7, initOwnPatchBytes(), fm8);
    expect(after.length).toBe(FM8_EXT0 + 7 * RECORD + FM8_REC_LEN);
    expect(patches(after)).toEqual(patches(before));
    const d = bankSlotData(after, 7);
    expect(d.padding).toBe("ctm1");
    expect([...d.pad]).toEqual([...initOwnPatchBytes()]);
    expect([...d.fm8!]).toEqual([...fm8]);
    expect(before.length).toBe(7 * RECORD + PATCH_SIZE);
  });

  it("clears a left-over FM record when the patch has none", () => {
    const withFm = putBankSlot(bank(), 1, initOwnPatchBytes(), fm8);
    const without = putBankSlot(withFm, 1, initOwnPatchBytes(), null);
    expect(bankSlotData(without, 1).fm8).toBeNull();
    expect(without.length).toBe(withFm.length);
  });

  it("refuses a record the bank has no patch for, and wrong sizes", () => {
    expect(() => putBankSlot(bank(2), 5, initOwnPatchBytes(), null)).toThrow(/no synth patch/);
    expect(() => putBankSlot(bank(), 0, new Uint8Array(64), null)).toThrow(/172/);
    expect(() => bankSlotData(bank(), 8)).toThrow(/0–7/);
  });
});

describe("the backup file", () => {
  const entry = ownBackupEntry({ kind: "pack", pack: "01_P", slot: 9 }, initOwnPatchBytes(), fm8)!;
  const backup: OwnBackup = { created: "2026-01-02T03:04:05.000Z", from: "copy", patches: [entry] };

  it("round-trips every byte", () => {
    const read = parseOwnBackup(serializeOwnBackup(backup));
    expect(read).toEqual(backup);
    expect(read.patches[0]!.pad.length).toBe(OWN_PAD_LEN);
  });

  it("is not made from a padding without a record", () => {
    expect(ownBackupEntry({ kind: "pack", pack: "01_P", slot: 0 }, new Uint8Array(OWN_PAD_LEN).fill(0xff), null)).toBeNull();
  });

  it("refuses anything else", () => {
    const j = (): { version: number; patches: Record<string, unknown>[] } => JSON.parse(serializeOwnBackup(backup));
    const bad = (edit: (o: ReturnType<typeof j>) => void): string => { const o = j(); edit(o); return JSON.stringify(o); };
    expect(() => parseOwnBackup("nope")).toThrow(/not JSON/);
    expect(() => parseOwnBackup("{}")).toThrow(/not an own-synth backup/);
    expect(() => parseOwnBackup(bad((o) => { o.version = 2; }))).toThrow(/version 2/);
    expect(() => parseOwnBackup(bad((o) => { o.patches[0]!["ctm"] = "AAAA"; }))).toThrow(/expected 172/);
    expect(() => parseOwnBackup(bad((o) => { o.patches[0]!["ctm"] = btoa("x".repeat(OWN_PAD_LEN)); }))).toThrow(/CTM1/);
    expect(() => parseOwnBackup(bad((o) => { o.patches[0]!["fm8"] = btoa("x".repeat(FM8_REC_LEN)); }))).toThrow(/FM record/);
    expect(() => parseOwnBackup(bad((o) => { o.patches[0]!["source"] = { kind: "pack", pack: "01_P", slot: 128 }; }))).toThrow(/source/);
  });
});
