// Writing to a Circuit Tracks SD card (P5) and to local pack copies, behind its own safeguards.
//
// Layout (docs/PLAN.md:151, sd_app.html:140-144): <volume>/Tracks/NN_Pack/Sessions/NN_Name.ncs and
// <volume>/Tracks/NN_Pack/PCM/NN_Name.wav. The firmware finds a file by its NN_ prefix alone, so any
// stray NN_something in those folders can be taken instead of the real file (sd_app.html:140): this
// module never leaves anything of its own there. Its temporary file starts with a dot.
//
// Every write is two calls: a plan (what would be written, backed up and removed, with a token that
// fingerprints the card's current files), then the write itself, which needs confirm: true and the
// same token, re-plans, and refuses if anything changed in between. The write:
//   1. copies each file it will replace or remove to a new backup set in ~/Circuit Desk/Card backups
//      (never on the card), checks the copy, and writes the set's manifest before touching the card;
//   2. writes each new file to a dot-named temporary file beside its target, fsyncs it, checks it,
//      renames it over the target (same folder, same volume) and fsyncs the folder;
//   3. reads every written file back and compares it byte for byte;
//   4. removes any AppleDouble (._*) or .DS_Store file that appeared during the write.
// A restore puts a backup set's files back (and removes what that write added), with its own backup.
//
// Only folders under the volumes root (/Volumes, or CIRCUIT_DESK_VOLUMES for tests) that resolve
// without symlinks to <volume>/Tracks/NN_Pack on a removable volume are accepted. Local pack copies
// (~/Circuit Desk/Packs/NN_Pack) go through the same steps, behind the ordinary write guard.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, statfsSync, statSync, unlinkSync, writeSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { checkWritable, isInside } from "./paths.ts";

export class CardError extends Error {
  constructor(message: string) { super(message); this.name = "CardError"; }
}

export interface VolumeInfo {
  removable: boolean;
  /** e.g. "msdos" (FAT32), "exfat"; null when not known. */
  fsType: string | null;
  /** How the answer was found. */
  note: string;
}
/** Says whether a mounted volume is removable media. Injected in tests. */
export type VolumeProbe = (mountPoint: string) => VolumeInfo;

const plistBool = (xml: string, key: string): boolean | null => {
  const m = new RegExp(`<key>${key}</key>\\s*<(true|false)\\s*/>`).exec(xml);
  return m ? m[1] === "true" : null;
};

/** macOS: `diskutil info -plist`. Removable = ejectable or removable media; never the boot volume. */
export const diskutilProbe: VolumeProbe = (mount) => {
  let xml: string;
  try { xml = execFileSync("/usr/sbin/diskutil", ["info", "-plist", mount], { encoding: "utf8", timeout: 10_000 }); } catch (e) {
    return { removable: false, fsType: null, note: `diskutil could not describe ${mount}: ${(e as Error).message.split("\n")[0]}` };
  }
  const fsType = /<key>FilesystemType<\/key>\s*<string>([^<]*)<\/string>/.exec(xml)?.[1] ?? null;
  const ejectable = plistBool(xml, "Ejectable"), removableMedia = plistBool(xml, "RemovableMedia") ?? plistBool(xml, "Removable");
  const removable = ejectable === true || removableMedia === true;
  return { removable, fsType, note: `diskutil: ejectable ${ejectable ?? "?"}, removable media ${removableMedia ?? "?"}` };
};

/** For a test volumes root: every folder counts as removable (nothing real is behind it). */
export const testRootProbe: VolumeProbe = () => ({ removable: true, fsType: null, note: "test volumes root: removable media not checked" });

export interface CardEnv {
  /** Where cards are mounted: /Volumes on macOS; a temporary folder in tests. */
  volumes: string;
  /** Where backup sets go (never on a card). */
  backups: string;
  /** Local pack copies (writable), or undefined. */
  packs?: string;
  probe: VolumeProbe;
  /** Tests only: called after each file lands, to imitate macOS dropping a ._ file beside it. */
  afterWrite?: (path: string) => void;
}

/** A pack that may be written: on a card, or a local copy. */
export interface Place {
  kind: "card" | "local";
  /** The volume's name, or "local". */
  label: string;
  /** The volume's mount point, or the local packs folder; file paths in manifests are relative to it. */
  root: string;
  packDir: string;
  pack: string;
  index: number;
  volume: VolumeInfo | null;
}

const PACK_RE = /^(\d\d)_./;
const SLOTS = 64;
/** Packs a card holds (sd_app.html:153). */
const PACKS = 31;
const FAT_BAD = /[\\/:*?"<>|]/g;
const JUNK = (n: string): boolean => n.startsWith("._") || n === ".DS_Store";

const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");
const pad2 = (n: number): string => String(n).padStart(2, "0");
const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;

/**
 * A file name part the device and FAT accept: printable ASCII, none of \ / : * ? " < > |, no space
 * or dot at either end, at most `max` characters (sd_app.html:318-330).
 */
export function cardName(raw: string, max: number, fallback: string): string {
  const s = raw.replace(/[^ -~]/g, "_").replace(FAT_BAD, "_").trim().slice(0, max).replace(/[ .]+$/, "").replace(/^[ .]+/, "");
  return s || fallback;
}
/** Project names in a file name: 31 characters with NN_ and .ncs (PLAN.md:153). */
export const PROJECT_NAME_MAX = 24;
/** Sample names in a file name: 30 characters with NN_ and .wav (sd_app.html:325). */
export const SAMPLE_NAME_MAX = 23;

function realOrThrow(p: string, what: string): string {
  try { return realpathSync(p); } catch { throw new CardError(`${what} ${p} does not exist`); }
}

/** The mounted volumes under the volumes root that have a Tracks folder (not the boot volume). */
export function listCardVolumes(env: CardEnv): { name: string; path: string; info: VolumeInfo }[] {
  if (!existsSync(env.volumes)) return [];
  const root = realpathSync(env.volumes);
  return readdirSync(root).sort().flatMap((name) => {
    if (name.startsWith(".")) return [];
    const path = join(root, name);
    try {
      if (lstatSync(path).isSymbolicLink() || realpathSync(path) === "/") return []; // the boot volume is a link to /
      if (!statSync(join(path, "Tracks")).isDirectory()) return [];
    } catch { return []; }
    return [{ name, path, info: env.probe(path) }];
  });
}

/**
 * Checks that `packDir` is a pack that may be written and says where it is. A card pack must be
 * <volumes root>/<volume>/Tracks/NN_Pack with no symlink on the way, on a removable volume, and not
 * pack 00 (PLAN.md:159). A local pack must be <packs>/NN_Pack.
 */
export function resolvePlace(packDir: string, env: CardEnv): Place {
  const abs = resolve(packDir);
  const real = realOrThrow(abs, "pack folder");
  if (!statSync(real).isDirectory()) throw new CardError(`${abs} is not a folder`);
  const volRoot = existsSync(env.volumes) ? realpathSync(env.volumes) : null;
  if (volRoot && isInside(real, volRoot)) {
    const rel = relative(volRoot, real).split(sep);
    if (rel.length !== 3 || rel[1] !== "Tracks") throw new CardError(`refusing ${abs}: a card pack is <card>/Tracks/NN_Pack`);
    // No link on the card's side of the path: the volume, its Tracks folder and the pack are real folders.
    for (let i = 1; i <= 3; i++) {
      if (lstatSync(join(volRoot, ...rel.slice(0, i))).isSymbolicLink()) throw new CardError(`refusing ${abs}: ${rel.slice(0, i).join("/")} is a symlink`);
    }
    const [name, , pack] = rel as [string, string, string];
    const m = PACK_RE.exec(pack);
    if (!m) throw new CardError(`refusing ${abs}: a pack folder is named NN_Name`);
    const index = Number(m[1]);
    if (index === 0) throw new CardError(`refusing ${abs}: Circuit Desk never writes pack 00 (docs/PLAN.md, write-back safety)`);
    if (index >= PACKS) throw new CardError(`refusing ${abs}: a card holds packs 00–${PACKS - 1}`);
    const volPath = join(volRoot, name);
    if (lstatSync(volPath).isSymbolicLink() || realpathSync(volPath) === "/") throw new CardError(`refusing ${abs}: not a mounted card`);
    const info = env.probe(volPath);
    if (!info.removable) throw new CardError(`refusing ${abs}: ${name} is not removable media (${info.note})`);
    return { kind: "card", label: name, root: volPath, packDir: real, pack, index, volume: info };
  }
  if (env.packs && existsSync(env.packs) && isInside(real, env.packs)) {
    const root = realpathSync(env.packs), rel = relative(root, real).split(sep);
    const m = rel.length === 1 ? PACK_RE.exec(rel[0]!) : null;
    if (!m) throw new CardError(`refusing ${abs}: a local pack is ${env.packs}/NN_Pack`);
    return { kind: "local", label: "local", root, packDir: real, pack: rel[0]!, index: Number(m[1]), volume: null };
  }
  throw new CardError(`refusing ${abs}: Circuit Desk writes packs only on a card (${env.volumes}/<card>/Tracks/NN_Pack) or in its local packs folder${env.packs ? ` (${env.packs})` : ""}`);
}

/** Files in `dir` whose NN_ prefix is `slot`: the device would take any of them for that slot. */
function occupants(dir: string, slot: number): string[] {
  const prefix = `${pad2(slot)}_`;
  return existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith(prefix)).sort() : [];
}

function junkIn(dirs: readonly string[]): string[] {
  return dirs.flatMap((d) => (existsSync(d) ? readdirSync(d).filter(JUNK).map((n) => join(d, n)) : []));
}

export interface FileOp { kind: "write" | "remove"; path: string; bytes?: Uint8Array }
export interface Existing { path: string; size: number; sha256: string }

export interface Plan {
  action: "write-project" | "import-sample" | "restore" | "restore-own-synth";
  /** Fingerprint of this plan and of the files it touches; the write needs the same token. */
  token: string;
  place: { kind: "card" | "local"; label: string; pack: string; packDir: string; removable: string | null; fsType: string | null };
  /** Files written, in order, with their size and SHA-256. */
  writes: { path: string; size: number; sha256: string; replaces: boolean }[];
  /** Files removed after the writes (each backed up first). */
  removes: string[];
  /** Files copied to the backup set first. */
  backups: Existing[];
  /** Where the backup set will be. */
  backupFolder: string;
  warnings: string[];
  /** AppleDouble and .DS_Store files already in the folders touched (left as they are). */
  junkBefore: string[];
}

export interface Done {
  backup: string;
  written: { path: string; size: number; sha256: string; verified: true }[];
  removed: string[];
  /** ._* / .DS_Store files that appeared during the write and were deleted. */
  cleaned: string[];
  notes: string[];
}

const NOTES = [
  "Each file was fsynced; macOS fsync does not flush the card reader's own cache, so eject the card in Finder before removing it.",
];

/** The pack folders a plan touches (for the junk check): the pack, its Tracks folder and each target folder. */
function touchedDirs(place: Place, ops: readonly FileOp[]): string[] {
  const dirs = new Set<string>([place.packDir, ...ops.map((o) => dirname(o.path))]);
  if (place.kind === "card") dirs.add(dirname(place.packDir));
  return [...dirs];
}

function backupFolderName(place: Place, stamp: string): string {
  return `${stamp} ${place.label.replace(/[/:\\]/g, "_")}`;
}

/** Builds a plan from file operations. Throws when something is unsafe. */
export function makePlan(action: Plan["action"], place: Place, ops: readonly FileOp[], env: CardEnv, warnings: string[] = []): Plan {
  for (const o of ops) {
    if (!isInside(o.path, place.packDir)) throw new CardError(`refusing ${o.path}: outside the pack ${place.packDir}`);
    if (place.kind === "local") checkWritable(o.path, [place.root]);
  }
  const backups: Existing[] = [];
  const writes = ops.filter((o) => o.kind === "write").map((o) => {
    const replaces = existsSync(o.path);
    return { path: o.path, size: o.bytes!.length, sha256: sha256(o.bytes!), replaces };
  });
  for (const o of ops) {
    if (!existsSync(o.path)) { if (o.kind === "remove") throw new CardError(`${o.path} is already gone`); continue; }
    const st = lstatSync(o.path);
    if (!st.isFile()) throw new CardError(`refusing ${o.path}: not a plain file`);
    backups.push({ path: o.path, size: st.size, sha256: sha256(new Uint8Array(readFileSync(o.path))) });
  }
  // Room on the volume for the new files (the temporary file sits beside the target).
  const need = writes.reduce((a, w) => a + w.size, 0);
  try {
    const fs = statfsSync(place.packDir);
    if (fs.bavail * fs.bsize < need + 1024 * 1024) throw new CardError(`not enough free space on ${place.label}: ${need} bytes needed`);
  } catch (e) { if (e instanceof CardError) throw e; }
  const junkBefore = junkIn(touchedDirs(place, ops));
  const removes = ops.filter((o) => o.kind === "remove").map((o) => o.path);
  const token = createHash("sha256").update(JSON.stringify({ action, root: place.root, packDir: place.packDir, writes, removes, backups })).digest("hex").slice(0, 32);
  return {
    action, token, writes, removes, backups, warnings, junkBefore,
    place: { kind: place.kind, label: place.label, pack: place.pack, packDir: place.packDir, removable: place.volume?.note ?? null, fsType: place.volume?.fsType ?? null },
    backupFolder: join(env.backups, backupFolderName(place, "<time>")),
  };
}

/** Writes `bytes` to `target` through a dot-named temporary file in the same folder. */
function atomicWrite(target: string, bytes: Uint8Array): void {
  const dir = dirname(target);
  const tmp = join(dir, `.circuit-desk-${process.pid}-${randomBytes(4).toString("hex")}.tmp`);
  try {
    const fd = openSync(tmp, "wx", 0o644);
    try {
      for (let off = 0; off < bytes.length;) off += writeSync(fd, bytes, off, bytes.length - off);
      fsyncSync(fd);
    } finally { closeSync(fd); }
    if (!sameBytes(new Uint8Array(readFileSync(tmp)), bytes)) throw new CardError(`the temporary file for ${target} did not read back as written; the target was not touched`);
    renameSync(tmp, target);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* not created, or already renamed */ }
    try { unlinkSync(join(dir, `._${basename(tmp)}`)); } catch { /* none */ }
    throw e;
  }
  fsyncDir(dir);
}

function fsyncDir(dir: string): void {
  try { const fd = openSync(dir, "r"); try { fsyncSync(fd); } finally { closeSync(fd); } } catch { /* not every file system syncs a folder */ }
}

export interface Manifest {
  version: 1;
  id: string;
  created: string;
  action: Plan["action"];
  place: { kind: "card" | "local"; label: string; pack: string };
  /** Files as they were before the write: path relative to the volume (or local packs folder) → backup file. */
  entries: { rel: string; backup: string; size: number; sha256: string }[];
  /** What the write put there. */
  written: { rel: string; size: number; sha256: string }[];
  removed: string[];
  cleaned: string[];
  complete: boolean;
}

function writeManifest(dir: string, m: Manifest): void {
  atomicWrite(join(dir, "manifest.json"), new TextEncoder().encode(JSON.stringify(m, null, 2)));
}

/**
 * Carries out a plan made a moment ago: re-plans with `replan`, refuses unless the token matches,
 * then backs up, writes, verifies and cleans up. `ops` and the plan come from the same replan call.
 */
export function commit(place: Place, ops: readonly FileOp[], plan: Plan, token: string, env: CardEnv): Done {
  if (plan.token !== token) throw new CardError("the card changed since the plan was made (or the plan is not this one): make the plan again and check it");
  process.env["COPYFILE_DISABLE"] = "1"; // no AppleDouble from any copy tool a child process might run
  const dirs = touchedDirs(place, ops);
  const before = new Set(junkIn(dirs));

  // 1. The backup set, outside the card.
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  let set = join(env.backups, backupFolderName(place, stamp));
  for (let n = 2; existsSync(set); n++) set = join(env.backups, `${backupFolderName(place, stamp)} (${n})`);
  checkWritable(join(set, "manifest.json"), [env.backups]);
  mkdirSync(set, { recursive: true });
  const rel = (p: string): string => relative(place.root, p).split(sep).join("/");
  const manifest: Manifest = {
    version: 1, id: basename(set), created: new Date().toISOString(), action: plan.action,
    place: { kind: place.kind, label: place.label, pack: place.pack }, entries: [], written: [], removed: [], cleaned: [], complete: false,
  };
  for (const b of plan.backups) {
    const bytes = new Uint8Array(readFileSync(b.path));
    if (sha256(bytes) !== b.sha256) throw new CardError(`${b.path} changed while backing it up; nothing was written to the card`);
    // Backups keep the pack's folder shape but never a "Tracks" folder (the write guard refuses those).
    const inSet = join(set, place.pack, relative(place.packDir, b.path));
    checkWritable(inSet, [env.backups]);
    mkdirSync(dirname(inSet), { recursive: true });
    const fd = openSync(inSet, "wx", 0o644);
    try { for (let off = 0; off < bytes.length;) off += writeSync(fd, bytes, off, bytes.length - off); fsyncSync(fd); } finally { closeSync(fd); }
    if (!sameBytes(new Uint8Array(readFileSync(inSet)), bytes)) throw new CardError(`the backup of ${b.path} did not read back as written; nothing was written to the card`);
    manifest.entries.push({ rel: rel(b.path), backup: relative(set, inSet).split(sep).join("/"), size: b.size, sha256: b.sha256 });
  }
  writeManifest(set, manifest);

  // 2–3. Writes (temporary file, fsync, rename, read back), then removals.
  const written: Done["written"] = [];
  for (const o of ops) {
    if (o.kind !== "write") continue;
    atomicWrite(o.path, o.bytes!);
    env.afterWrite?.(o.path);
    if (!sameBytes(new Uint8Array(readFileSync(o.path)), o.bytes!)) throw new CardError(`${o.path} did not read back as written; restore backup ${manifest.id}`);
    written.push({ path: o.path, size: o.bytes!.length, sha256: sha256(o.bytes!), verified: true });
    manifest.written.push({ rel: rel(o.path), size: o.bytes!.length, sha256: sha256(o.bytes!) });
  }
  const removed: string[] = [];
  for (const o of ops) {
    if (o.kind !== "remove") continue;
    unlinkSync(o.path); removed.push(o.path); manifest.removed.push(rel(o.path));
  }
  for (const d of dirs) fsyncDir(d);

  // 4. Nothing of ours left behind: AppleDouble / .DS_Store files that appeared during the write.
  const cleaned: string[] = [];
  for (const j of junkIn(dirs)) if (!before.has(j)) { try { unlinkSync(j); cleaned.push(j); } catch { /* gone */ } }
  // A last read-back after the clean-up.
  for (const w of written) if (sha256(new Uint8Array(readFileSync(w.path))) !== w.sha256) throw new CardError(`${w.path} changed after writing; restore backup ${manifest.id}`);
  manifest.cleaned = cleaned.map(rel); manifest.complete = true;
  writeManifest(set, manifest);
  return { backup: set, written, removed, cleaned, notes: NOTES };
}

/** The write operations that put `bytes` in slot `slot` of `sub` ("Sessions" or "PCM") as NN_name.ext. */
export function slotOps(place: Place, sub: "Sessions" | "PCM", slot: number, name: string, ext: ".ncs" | ".wav", bytes: Uint8Array): { ops: FileOp[]; warnings: string[]; file: string } {
  if (!Number.isInteger(slot) || slot < 0 || slot >= SLOTS) throw new CardError(`slot must be 0–${SLOTS - 1} (the file's NN_ prefix), got ${slot}`);
  const dir = join(place.packDir, sub);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new CardError(`the pack ${place.pack} has no ${sub} folder`);
  const file = `${pad2(slot)}_${name}${ext}`;
  const target = join(dir, file);
  const ops: FileOp[] = [{ kind: "write", path: target, bytes }];
  const warnings: string[] = [];
  for (const o of occupants(dir, slot)) {
    // A name differing only in case is the same file on FAT and APFS: the write replaces it.
    if (o.toLowerCase() === file.toLowerCase()) continue;
    if (!o.toLowerCase().endsWith(ext)) warnings.push(`${sub}/${o} also starts with ${pad2(slot)}_ and is not a ${ext} file: the device may take it for this slot. It is removed (backed up first).`);
    ops.push({ kind: "remove", path: join(dir, o) });
  }
  return { ops, warnings, file };
}

/** Reads a backup set's manifest. */
export function readManifest(env: CardEnv, id: string): Manifest {
  if (!id || id.includes("/") || id.includes("\\") || id.startsWith(".")) throw new CardError(`no backup "${id}"`);
  const p = join(env.backups, id, "manifest.json");
  if (!existsSync(p)) throw new CardError(`no backup "${id}" in ${env.backups}`);
  return JSON.parse(readFileSync(p, "utf8")) as Manifest;
}

export function listBackups(env: CardEnv): (Manifest & { folder: string })[] {
  if (!existsSync(env.backups)) return [];
  return readdirSync(env.backups).sort().reverse().flatMap((id) => {
    try { return [{ ...readManifest(env, id), folder: join(env.backups, id) }]; } catch { return []; }
  });
}

/** The place a backup set belongs to, if its card (or local pack) is there now. */
export function manifestPlace(env: CardEnv, m: Manifest): Place {
  if (m.place.kind === "card") return resolvePlace(join(env.volumes, m.place.label, "Tracks", m.place.pack), env);
  if (!env.packs) throw new CardError("no local packs folder");
  return resolvePlace(join(env.packs, m.place.pack), env);
}

/** Operations that undo a backup set's write: put each backed-up file back, remove what it added. */
export function restoreOps(env: CardEnv, m: Manifest, place: Place): { ops: FileOp[]; warnings: string[] } {
  if (!m.complete) throw new CardError(`backup ${m.id} is incomplete (the write stopped before finishing): restore its files by hand from ${join(env.backups, m.id)}`);
  const at = (rel: string): string => {
    const p = resolve(place.root, ...rel.split("/"));
    if (!isInside(p, place.packDir)) throw new CardError(`backup ${m.id} names ${rel}, outside the pack`);
    return p;
  };
  const ops: FileOp[] = [], warnings: string[] = [];
  const restored = new Set(m.entries.map((e) => e.rel.toLowerCase()));
  for (const e of m.entries) {
    const bytes = new Uint8Array(readFileSync(join(env.backups, m.id, ...e.backup.split("/"))));
    if (sha256(bytes) !== e.sha256) throw new CardError(`the backup copy of ${e.rel} is damaged (its SHA-256 does not match the manifest)`);
    ops.push({ kind: "write", path: at(e.rel), bytes });
  }
  for (const w of m.written) {
    if (restored.has(w.rel.toLowerCase())) continue;
    const p = at(w.rel);
    if (!existsSync(p)) continue;
    if (sha256(new Uint8Array(readFileSync(p))) !== w.sha256) { warnings.push(`${w.rel} changed since that write, so it is left as it is`); continue; }
    ops.push({ kind: "remove", path: p });
  }
  return { ops, warnings };
}
