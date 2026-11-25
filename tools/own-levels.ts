// One note on every CIRCUIT-HACKS example patch through the own-synth preview: peak and RMS per
// patch and the median per engine, to compare the engines' relative levels.
//   node tools/own-levels.ts [--note 60] [--velocity 100] [--json out.json]
import { writeFileSync } from "node:fs";
import { HACKS_PATCHES } from "@circuit-desk/patch/hacks";
import { OwnSynth } from "../packages/engine/src/own/synth.ts";
import { OWN_SOURCES } from "../packages/engine/src/own/sources.ts";

const SR = 48_000;
const arg = (name: string, fallback: string): string => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? fallback : process.argv[at + 1]!;
};
const note = Number(arg("note", "60")), velocity = Number(arg("velocity", "100"));

const rows = HACKS_PATCHES.map((p) => {
  const s = new OwnSynth(SR, OWN_SOURCES);
  s.setup({ pad: p.pad, fm8: p.fm8, bpm: 120 });
  s.noteOn(0, note, velocity);
  s.noteOff(SR, note);
  const l = new Float32Array(SR * 1.5), r = new Float32Array(SR * 1.5);
  s.process(l, r, 0);
  let peak = 0, sum = 0;
  for (let i = 0; i < l.length; i++) {
    peak = Math.max(peak, Math.abs(l[i]!), Math.abs(r[i]!));
    if (i < SR / 2) sum += l[i]! * l[i]!;
  }
  return { id: p.id, name: p.name, engine: p.engine, peak, rms: Math.sqrt(sum / (SR / 2)) };
});

const median = (v: number[]): number => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? (s[(s.length - 1) >> 1]! + s[s.length >> 1]!) / 2 : 0;
};
for (const r of rows) console.log(`${r.id} ${r.engine.padEnd(10)} peak ${r.peak.toFixed(3)} rms ${r.rms.toFixed(3)} ${r.name}`);
console.log("\nengine      n  peak median [min, max]   rms median");
for (const e of new Set(rows.map((r) => r.engine))) {
  const of = rows.filter((r) => r.engine === e), peaks = of.map((r) => r.peak);
  console.log(`${e.padEnd(10)} ${String(of.length).padStart(2)}  ${median(peaks).toFixed(3)} [${Math.min(...peaks).toFixed(3)}, ${Math.max(...peaks).toFixed(3)}]  ${median(of.map((r) => r.rms)).toFixed(3)}`);
}
const json = arg("json", "");
if (json) writeFileSync(json, JSON.stringify(rows));
