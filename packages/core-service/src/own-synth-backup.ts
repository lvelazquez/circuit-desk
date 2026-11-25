// CIRCUIT-HACKS own-synth patches on disk: gather them from a pack, a card copy or a folder of
// projects (reads only), and work out what restoring a backup into a pack's patch banks would write.
// The format and the slot bytes are in packages/patch/src/ownbackup.ts; the write itself goes
// through card.ts (plan, backup, atomic write, read-back), for local pack copies only.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import * as N from "@circuit-desk/ncs";
import * as P from "@circuit-desk/patch";
import { CardError, type FileOp } from "./card.ts";

const isDir = (p: string): boolean => existsSync(p) && statSync(p).isDirectory();
/** Names in a folder, without dot files (AppleDouble among them), in order. */
const names = (dir: string): string[] => readdirSync(dir).filter((n) => !n.startsWith(".")).sort();

/** A pack's bank files by number (the NN_ prefix, which is what the firmware reads). */
function bankFiles(patches: string): Map<number, string[]> {
  const out = new Map<number, string[]>();
  for (const n of names(patches)) {
    const m = /^(\d\d)_.*\.cpb$/i.exec(n);
    if (m) out.set(Number(m[1]), [...(out.get(Number(m[1])) ?? []), n]);
  }
  return out;
}

interface Source { dir: string; pack: string | null }

/** The packs under `folder`: a card (copy) with Tracks/, a Tracks folder, one pack, or loose projects. */
function sourcesIn(folder: string): Source[] {
  const packsOf = (dir: string): Source[] => names(dir).filter((n) => /^\d\d_/.test(n) && isDir(join(dir, n))).map((n) => ({ dir: join(dir, n), pack: n }));
  if (isDir(join(folder, "Tracks"))) return packsOf(join(folder, "Tracks"));
  if (basename(folder) === "Tracks") return packsOf(folder);
  if (isDir(join(folder, "Patches")) || isDir(join(folder, "Sessions"))) return [{ dir: folder, pack: basename(folder) }];
  return [{ dir: folder, pack: null }];
}

/**
 * Every own-synth patch under `folder`: the slots of each pack's banks, and MIDI 1 / 2's own synth
 * saved in each project (Sessions/, or .ncs files lying in the folder itself). Reads only.
 */
export function collectOwnSynth(folder: string, created = new Date()): { backup: P.OwnBackup; warnings: string[] } {
  const root = resolve(folder);
  if (!isDir(root)) throw new CardError(`${folder} is not a folder`);
  const patches: P.OwnBackupEntry[] = [], warnings: string[] = [];
  let banksSeen = 0, projectsSeen = 0;
  for (const { dir, pack } of sourcesIn(root)) {
    const bankDir = join(dir, "Patches");
    if (pack !== null && isDir(bankDir)) {
      for (const [bank, files] of [...bankFiles(bankDir)].sort((a, b) => a[0] - b[0])) {
        if (files.length > 1) warnings.push(`${pack}: ${files.join(" and ")} share a bank number; each was read`);
        if (bank >= P.OWN_SLOTS / P.RECORDS) { warnings.push(`${pack}/Patches/${files.join(", ")}: past the ${P.OWN_SLOTS} own-synth slots, not read`); continue; }
        for (const f of files) {
          banksSeen++;
          const bytes = new Uint8Array(readFileSync(join(bankDir, f)));
          for (let record = 0; record < P.RECORDS; record++) {
            const d = P.bankSlotData(bytes, record);
            const slot = bank * P.RECORDS + record;
            const e = P.ownBackupEntry({ kind: "pack", pack, slot }, d.pad, d.fm8);
            if (e) patches.push(e);
            else if (d.padding === "other") warnings.push(`${pack}/Patches/${f} record ${record}: unknown data in the padding (no CTM1), not backed up`);
          }
        }
      }
    }
    const sessions = isDir(join(dir, "Sessions")) ? join(dir, "Sessions") : dir;
    for (const f of names(sessions).filter((n) => /\.ncs$/i.test(n))) {
      projectsSeen++;
      let project: N.Project;
      try { project = N.openProject(new Uint8Array(readFileSync(join(sessions, f)))); } catch (e) {
        warnings.push(`${f}: not read (${(e as Error).message})`);
        continue;
      }
      for (const t of [0, 1] as const) {
        const o = N.readProjectOwnSynth(project, t);
        if (!o) continue;
        const e = P.ownBackupEntry({ kind: "project", pack, file: f, track: (t + 1) as 1 | 2 }, o.pad, o.fm8Raw);
        if (e) patches.push(e);
        if (!o.sumOk) warnings.push(`${f} MIDI ${t + 1}: the project's own-synth sum does not match`);
      }
    }
  }
  if (!banksSeen && !projectsSeen) throw new CardError(`${folder} holds no patch banks and no projects (give a card copy, a pack folder or a folder of .ncs files)`);
  for (const e of patches) if (e.state !== "ok") warnings.push(`${sourceLabel(e.source)}: damaged record (wrong sum), kept as it is`);
  return { backup: { created: created.toISOString(), from: basename(root), patches }, warnings };
}

export function sourceLabel(s: P.OwnBackupSource): string {
  return s.kind === "pack" ? `${s.pack} slot ${s.slot}` : `${s.pack ? `${s.pack}/` : ""}${s.file} MIDI ${s.track}`;
}

export interface OwnRestoreOptions {
  /** Which pack's slots to restore, when the backup holds more than one. */
  from?: string;
  /** Only these slots (0–127); default every slot of that pack. */
  slots?: readonly number[];
  /** One patch by its index in the backup (a project's patch too), put in slot `toSlot`. */
  entry?: number;
  toSlot?: number;
  /** Overwrite slots that hold something else. */
  replace?: boolean;
}

export interface OwnRestoreSlot {
  slot: number;
  name: string;
  engine: string;
  from: string;
  action: "write" | "replace" | "unchanged" | "skipped";
  why: string | null;
}

/** The backup's patches the options ask for, each with the slot it goes to. */
function selection(backup: P.OwnBackup, o: OwnRestoreOptions): { entry: P.OwnBackupEntry; slot: number }[] {
  const checkSlot = (n: number): number => {
    if (!Number.isInteger(n) || n < 0 || n >= P.OWN_SLOTS) throw new CardError(`slot must be 0–${P.OWN_SLOTS - 1}, got ${n}`);
    return n;
  };
  if (o.entry !== undefined || o.toSlot !== undefined) {
    if (o.entry === undefined || o.toSlot === undefined) throw new CardError("restoring one patch needs both entry and toSlot");
    if (o.from !== undefined || o.slots !== undefined) throw new CardError("give either entry and toSlot, or from and slots");
    const entry = backup.patches[o.entry];
    if (!entry) throw new CardError(`the backup has no patch ${o.entry}`);
    return [{ entry, slot: checkSlot(o.toSlot) }];
  }
  const inPacks = backup.patches.flatMap((entry) => (entry.source.kind === "pack" ? [{ entry, pack: entry.source.pack, slot: entry.source.slot }] : []));
  const packs = [...new Set(inPacks.map((x) => x.pack))];
  if (!packs.length) throw new CardError("the backup holds no pack slots (only projects' patches): give entry and toSlot");
  const from = o.from ?? (packs.length === 1 ? packs[0]! : null);
  if (from === null) throw new CardError(`the backup holds several packs, give from: ${packs.join(", ")}`);
  if (!packs.includes(from)) throw new CardError(`the backup has no pack "${from}" (it has ${packs.join(", ")})`);
  const wanted = o.slots?.map(checkSlot);
  const chosen = inPacks.filter((x) => x.pack === from && (!wanted || wanted.includes(x.slot)));
  const missing = wanted?.filter((n) => !chosen.some((x) => x.slot === n)) ?? [];
  if (missing.length) throw new CardError(`the backup has no patch in slot ${missing.join(", ")} of ${from}`);
  const twice = chosen.find((x, i) => chosen.findIndex((y) => y.slot === x.slot) !== i);
  if (twice) throw new CardError(`the backup holds slot ${twice.slot} of ${from} twice: restore it with entry and toSlot`);
  return chosen;
}

const same = (a: Uint8Array | null, b: Uint8Array | null): boolean => (a === null || b === null ? a === b : a.length === b.length && a.every((x, i) => x === b[i]));

/**
 * What restoring into the pack folder `packDir` would write: one operation per bank file that
 * changes, and what happens to each slot. A slot that holds something else is skipped unless
 * `replace`; a slot whose synth patch the pack does not have is always skipped. Reads only.
 */
export function ownRestoreOps(backup: P.OwnBackup, packDir: string, o: OwnRestoreOptions): { ops: FileOp[]; slots: OwnRestoreSlot[]; warnings: string[] } {
  const bankDir = join(packDir, "Patches");
  if (!isDir(bankDir)) throw new CardError(`the pack ${basename(packDir)} has no Patches folder`);
  const files = bankFiles(bankDir);
  const changed = new Map<string, { before: Uint8Array; after: Uint8Array }>();
  const warnings: string[] = [], slots: OwnRestoreSlot[] = [];
  for (const { entry, slot } of selection(backup, o)) {
    const bank = Math.floor(slot / P.RECORDS), record = slot % P.RECORDS;
    const row = (action: OwnRestoreSlot["action"], why: string | null = null): void => {
      slots.push({ slot, name: entry.name, engine: entry.engine, from: sourceLabel(entry.source), action, why });
    };
    const found = files.get(bank) ?? [];
    if (found.length !== 1) { row("skipped", found.length ? `bank ${bank} has ${found.length} files (${found.join(", ")})` : `the pack has no bank ${bank} file`); continue; }
    const path = join(bankDir, found[0]!);
    let file = changed.get(path);
    if (!file) {
      const bytes = new Uint8Array(readFileSync(path));
      file = { before: bytes, after: bytes };
      changed.set(path, file);
    }
    const now = P.bankSlotData(file.after, record);
    if (!now.hasPatch) { row("skipped", `${found[0]} has no synth patch in record ${record}`); continue; }
    if (same(now.pad, entry.pad) && same(now.fm8, entry.fm8)) { row("unchanged"); continue; }
    const free = now.padding === "empty" || now.padding === "none";
    if (!free && !o.replace) { row("skipped", now.padding === "ctm1" ? "holds another own-synth patch (replace to overwrite)" : "holds unknown data (replace to overwrite)"); continue; }
    file.after = P.putBankSlot(file.after, record, entry.pad, entry.fm8);
    row(free ? "write" : "replace");
    if (entry.state !== "ok") warnings.push(`slot ${slot}: the backed-up record is damaged (wrong sum); the device will not load it`);
  }
  const ops = [...changed].flatMap(([path, f]): FileOp[] => (f.after === f.before ? [] : [{ kind: "write", path, bytes: f.after }]));
  return { ops, slots, warnings };
}
