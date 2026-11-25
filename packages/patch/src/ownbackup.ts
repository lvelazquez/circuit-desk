// Backup and restore of CIRCUIT-HACKS own-synth patches: the file format (docs/own-synth-backup.md) and
// the bytes of one slot in a pack's patch bank. Pure: nothing here reads a file or opens a port.
//
// Slot n (0..127) is the padding of record n % 8 of bank n / 8, and its 8-operator FM record, when it
// has one, sits at 4 096 + 512 × (n % 8) of the same bank (circuit-hacks-rc tools/patchtool.py header,
// tools/fm8store.py:3-6). The 340-byte stock patch of the record is never read into a backup nor changed.
import { PATCH_SIZE } from "./format.ts";
import { paddingKind, RECORD, RECORDS, type PaddingKind } from "./bank.ts";
import { FM8_EXT0, FM8_REC_LEN, FM8_PARAMS, OWN_PAD_LEN, parseOwnPatch, type OwnEngine } from "./ownsynth.ts";

export const OWN_SLOTS = 128;
export const OWN_BACKUP_FORMAT = "circuit-desk own-synth backup";
export const OWN_BACKUP_VERSION = 1;

/** Where a backed-up patch came from: a pack slot, or MIDI 1 / 2's own synth saved in a project. */
export type OwnBackupSource =
  | { kind: "pack"; pack: string; slot: number }
  | { kind: "project"; pack: string | null; file: string; track: 1 | 2 };

export interface OwnBackupEntry {
  source: OwnBackupSource;
  name: string;
  engine: OwnEngine;
  /** "bad-sum": the record is damaged; it is kept byte for byte. */
  state: "ok" | "bad-sum";
  /** The 172-byte record (the same bytes as CIRCUIT-HACKS' .ctm file). */
  pad: Uint8Array;
  /** The 224-byte 8-operator FM record, or null when the slot has none. */
  fm8: Uint8Array | null;
}

export interface OwnBackup {
  created: string;
  /** The name of the folder that was backed up. */
  from: string;
  patches: OwnBackupEntry[];
}

/** An entry for a record and its FM record, or null when the record is not a CTM1 one. */
export function ownBackupEntry(source: OwnBackupSource, pad: Uint8Array, fm8: Uint8Array | null): OwnBackupEntry | null {
  const full = new Uint8Array(OWN_PAD_LEN).fill(0xff);
  full.set(pad.subarray(0, OWN_PAD_LEN));
  const p = parseOwnPatch(full);
  return p ? { source, name: p.name, engine: p.engine, state: p.state, pad: full, fm8: fm8 ? fm8.slice() : null } : null;
}

const isFm8 = (b: Uint8Array): boolean => b.length >= FM8_PARAMS + 6 && b[0] === 0x46 && b[1] === 0x4d && b[2] === 0x38 && b[3] === 1;

export interface BankSlotData {
  /** What the record's padding holds now. */
  padding: PaddingKind;
  /** Whether the file holds the record's 340-byte patch at all. */
  hasPatch: boolean;
  /** The padding, extended with 0xFF to 172 bytes. */
  pad: Uint8Array;
  /** The 224-byte FM record when one is there (by its signature), else null. */
  fm8: Uint8Array | null;
}

function checkRecord(record: number): void {
  if (!Number.isInteger(record) || record < 0 || record >= RECORDS) throw new RangeError(`a bank has records 0–${RECORDS - 1}, got ${record}`);
}

/** The own-synth bytes of record `record` of a bank file. */
export function bankSlotData(file: Uint8Array, record: number): BankSlotData {
  checkRecord(record);
  const at = record * RECORD + PATCH_SIZE;
  const stored = file.subarray(Math.min(at, file.length), Math.min((record + 1) * RECORD, file.length));
  const pad = new Uint8Array(OWN_PAD_LEN).fill(0xff);
  pad.set(stored);
  const ext = FM8_EXT0 + RECORD * record;
  const rec = new Uint8Array(FM8_REC_LEN).fill(0xff);
  rec.set(file.subarray(Math.min(ext, file.length), Math.min(ext + FM8_REC_LEN, file.length)));
  return { padding: paddingKind(stored), hasPatch: file.length >= at, pad, fm8: isFm8(rec) ? rec : null };
}

/**
 * A copy of the bank file with record `record`'s own-synth bytes replaced: the padding, and the FM
 * record (null clears one that is there). The file grows with 0xFF where it is too short, as
 * CIRCUIT-HACKS' tools do (patchtool.py write_slot); it must already hold the record's synth patch,
 * since a patch is never made up here.
 */
export function putBankSlot(file: Uint8Array, record: number, pad: Uint8Array, fm8: Uint8Array | null): Uint8Array {
  const before = bankSlotData(file, record);
  if (!before.hasPatch) throw new RangeError(`the bank has no synth patch in record ${record}`);
  if (pad.length !== OWN_PAD_LEN) throw new RangeError(`an own-synth record is ${OWN_PAD_LEN} bytes, got ${pad.length}`);
  if (fm8 && fm8.length !== FM8_REC_LEN) throw new RangeError(`an FM record is ${FM8_REC_LEN} bytes, got ${fm8.length}`);
  const ext = FM8_EXT0 + RECORD * record;
  const out = new Uint8Array(Math.max(file.length, (record + 1) * RECORD, fm8 ? ext + FM8_REC_LEN : 0)).fill(0xff);
  out.set(file);
  out.set(pad, record * RECORD + PATCH_SIZE);
  if (fm8) out.set(fm8, ext);
  else if (before.fm8) out.fill(0xff, ext, Math.min(ext + FM8_REC_LEN, out.length));
  return out;
}

// ── The file ─────────────────────────────────────────────────────────────────────────────────

const toBase64 = (b: Uint8Array): string => btoa(String.fromCharCode(...b));
function fromBase64(v: unknown, length: number, what: string): Uint8Array {
  if (typeof v !== "string") throw new RangeError(`${what} is missing`);
  let s: string;
  try { s = atob(v); } catch { throw new RangeError(`${what} is not base64`); }
  if (s.length !== length) throw new RangeError(`${what} is ${s.length} bytes, expected ${length}`);
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

/** The backup as the JSON text of docs/own-synth-backup.md. */
export function serializeOwnBackup(b: OwnBackup): string {
  return `${JSON.stringify({
    format: OWN_BACKUP_FORMAT, version: OWN_BACKUP_VERSION, created: b.created, from: b.from,
    patches: b.patches.map((e) => ({ source: e.source, name: e.name, engine: e.engine, state: e.state, ctm: toBase64(e.pad), fm8: e.fm8 ? toBase64(e.fm8) : null })),
  }, null, 1)}\n`;
}

function parseSource(v: unknown, what: string): OwnBackupSource {
  const s = (v ?? {}) as Record<string, unknown>;
  if (s["kind"] === "pack") {
    const slot = s["slot"];
    if (typeof s["pack"] === "string" && typeof slot === "number" && Number.isInteger(slot) && slot >= 0 && slot < OWN_SLOTS) return { kind: "pack", pack: s["pack"], slot };
  } else if (s["kind"] === "project") {
    const track = s["track"], pack = s["pack"];
    if (typeof s["file"] === "string" && (track === 1 || track === 2) && (pack === null || typeof pack === "string")) return { kind: "project", pack, file: s["file"], track };
  }
  throw new RangeError(`${what} has no valid source`);
}

/** Reads a backup file; the name, engine and state are taken from the record's own bytes. */
export function parseOwnBackup(text: string): OwnBackup {
  let j: Record<string, unknown>;
  try { j = JSON.parse(text) as Record<string, unknown>; } catch { throw new RangeError("not an own-synth backup: not JSON"); }
  if (j?.["format"] !== OWN_BACKUP_FORMAT) throw new RangeError("not an own-synth backup");
  if (j["version"] !== OWN_BACKUP_VERSION) throw new RangeError(`own-synth backup version ${String(j["version"])} is not supported (this reads version ${OWN_BACKUP_VERSION})`);
  if (!Array.isArray(j["patches"])) throw new RangeError("the backup has no patch list");
  const patches = (j["patches"] as unknown[]).map((raw, i) => {
    const e = (raw ?? {}) as Record<string, unknown>, what = `patch ${i}`;
    const pad = fromBase64(e["ctm"], OWN_PAD_LEN, `${what}: ctm`);
    const fm8 = e["fm8"] == null ? null : fromBase64(e["fm8"], FM8_REC_LEN, `${what}: fm8`);
    if (fm8 && !isFm8(fm8)) throw new RangeError(`${what}: fm8 is not an 8-operator FM record`);
    const entry = ownBackupEntry(parseSource(e["source"], what), pad, fm8);
    if (!entry) throw new RangeError(`${what}: not a CTM1 record`);
    return entry;
  });
  return { created: String(j["created"] ?? ""), from: String(j["from"] ?? ""), patches };
}
