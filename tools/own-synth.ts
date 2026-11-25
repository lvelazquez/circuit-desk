// Back up and restore CIRCUIT-HACKS own-synth patches (docs/own-synth-backup.md). Files only: no MIDI
// port is opened and nothing is sent to a device.
//
//   npm run own-synth -- backup <card copy | pack | folder of .ncs>
//   npm run own-synth -- list <backup.ownsynth.json>
//   npm run own-synth -- restore <backup.ownsynth.json> <local pack copy> [--from pack] [--slots 0,1]
//                        [--entry n --to-slot s] [--replace] [--yes]
//
// restore writes only into a local pack copy (~/Circuit Desk/Packs/NN_Name), never a card. Without
// --yes it prints the plan and writes nothing; with --yes it backs up each bank file first.
import { resolve } from "node:path";
import { ProjectService, ServiceError, UnsafeWriteError } from "../packages/core-service/src/index.ts";

const args = process.argv.slice(2);
const flag = (name: string): boolean => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };
const option = (name: string): string | undefined => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) fail(`${name} needs a value`);
  args.splice(i, 2);
  return v;
};
function fail(message: string): never { console.error(message); process.exit(2); }

const usage = "usage: own-synth.ts backup <folder> | list <file> | restore <file> <local pack> [--from pack] [--slots 0,1] [--entry n --to-slot s] [--replace] [--yes]";
const yes = flag("--yes"), replace = flag("--replace");
const from = option("--from"), slots = option("--slots")?.split(",").map(Number), entry = option("--entry"), toSlot = option("--to-slot");
const [mode, a, b, ...rest] = args;
if (!a || rest.length || a.startsWith("--") || b?.startsWith("--")) fail(usage);

const rows = (list: { entry: number; where: string; name: string; engineName: string; fm8: boolean; recordState: string }[]): void => {
  for (const p of list) console.log(`  ${String(p.entry).padStart(3)}  ${p.where}: ${p.name || "(unnamed)"}, ${p.engineName}${p.fm8 ? ", 8-operator FM" : ""}${p.recordState === "ok" ? "" : ", DAMAGED"}`);
};

const service = new ProjectService();
try {
  if (mode === "backup" && !b) {
    const r = service.ownSynthBackup(resolve(a));
    rows(r.patches);
    for (const w of r.warnings) console.log(`warning: ${w}`);
    console.log(r.path ? `${r.patches.length} patch(es) → ${r.path}` : "No own-synth patch found: nothing written.");
  } else if (mode === "list" && !b) {
    const r = service.ownSynthBackupList(resolve(a));
    console.log(`Backup of ${r.from}, ${r.created}: ${r.patches.length} patch(es)`);
    rows(r.patches);
  } else if (mode === "restore" && b) {
    const opts = {
      ...(from !== undefined ? { from } : {}), ...(slots ? { slots } : {}), ...(entry !== undefined ? { entry: Number(entry) } : {}),
      ...(toSlot !== undefined ? { toSlot: Number(toSlot) } : {}), ...(replace ? { replace } : {}),
    };
    const plan = service.ownSynthRestorePlan(resolve(a), resolve(b), opts);
    for (const s of plan.slots) console.log(`  slot ${s.slot}: ${s.action} "${s.name || "(unnamed)"}" from ${s.from}${s.why ? ` (${s.why})` : ""}`);
    for (const w of plan.warnings) console.log(`warning: ${w}`);
    for (const w of plan.writes) console.log(`  writes ${w.path} (${w.size} bytes), backed up first to ${plan.backupFolder}`);
    if (!plan.writes.length) console.log("Nothing to restore.");
    else if (!yes) console.log("Dry run: nothing written. Add --yes to write the files above.");
    else {
      const done = service.ownSynthRestore(resolve(a), resolve(b), { ...opts, confirm: true, token: plan.token });
      console.log(`Written and read back: ${done.written.length} file(s). Backup: ${done.backup}`);
    }
  } else fail(usage);
} catch (e) {
  if (!(e instanceof ServiceError || e instanceof UnsafeWriteError)) throw e;
  console.error(e.message);
  process.exitCode = 1;
}
