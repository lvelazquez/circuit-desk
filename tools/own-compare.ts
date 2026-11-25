// Renders the scenarios of tools/own-golden/scenarios.json through the own-synth preview and compares
// them with the references from the real DSP code in emulation (tools/own-golden/render.py), when
// those are on this machine. Prints peak and RMS levels and the difference signal, FM patches too (fm.py).
//   node tools/own-compare.ts [--dir "~/Circuit Desk/Firmware-derived/own-golden"] [--json out.json]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compareScenario, loadScenarios, renderFmFrozen, type FmReference } from "./own-golden/preview.ts";

const arg = (name: string): string | null => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? null : process.argv[at + 1]!;
};
const dir = arg("dir") ?? join(homedir(), "Circuit Desk/Firmware-derived/own-golden");
const scenarios = loadScenarios(fileURLToPath(new URL("./own-golden/scenarios.json", import.meta.url)));

console.log("scenario                  peak dsp  preview   rms dsp  preview  level dB  difference dB");
const rows = [];
for (const sc of scenarios) {
  const file = join(dir, `${sc.name}.json`);
  if (!existsSync(file)) continue;
  const reference = (JSON.parse(readFileSync(file, "utf8")) as { samples: number[] }).samples;
  const r = compareScenario(sc, reference);
  rows.push(r);
  console.log(
    `${sc.name.padEnd(24)} ${r.peak[0].toFixed(4).padStart(9)} ${r.peak[1].toFixed(4).padStart(8)} ${r.rms[0].toFixed(4).padStart(9)} ${r.rms[1].toFixed(4).padStart(8)} ${r.levelDb.toFixed(2).padStart(9)} ${r.differenceDb.toFixed(1).padStart(12)}`,
  );
}
if (rows.length === 0) console.log(`no references in ${dir}; see tools/own-golden/render.py`);

// FM: the operators alone (the noise operator's generator starts elsewhere on the device).
const fmFile = join(dir, "fm.json");
const patches = arg("patches") ?? join(homedir(), "Personal Repo/circuit-hacks-rc/docs/patches");
if (existsSync(fmFile) && existsSync(patches)) {
  console.log("\nFM patch                  peak dsp  preview  level dB  difference dB");
  const differences: number[] = [];
  for (const ref of JSON.parse(readFileSync(fmFile, "utf8")) as FmReference[]) {
    const out = renderFmFrozen(new Uint8Array(readFileSync(join(patches, ref.file))), ref, ref.samples.length);
    let pa = 0, pb = 0, a2 = 0, b2 = 0, d2 = 0;
    for (let i = 0; i < out.length; i++) {
      const a = ref.samples[i]!, b = out[i]!;
      pa = Math.max(pa, Math.abs(a));
      pb = Math.max(pb, Math.abs(b));
      a2 += a * a;
      b2 += b * b;
      d2 += (a - b) * (a - b);
    }
    const difference = 10 * Math.log10(d2 / a2 + 1e-12);
    differences.push(difference);
    console.log(
      `${ref.file.slice(0, 24).padEnd(24)} ${pa.toFixed(4).padStart(9)} ${pb.toFixed(4).padStart(8)} ${(10 * Math.log10(b2 / a2)).toFixed(2).padStart(9)} ${difference.toFixed(1).padStart(12)}`,
    );
  }
  differences.sort((x, y) => x - y);
  console.log(`difference dB over ${differences.length} patches: median ${differences[differences.length >> 1]!.toFixed(1)}, worst ${differences.at(-1)!.toFixed(1)}`);
}
const json = arg("json");
if (json) writeFileSync(json, JSON.stringify(rows));
