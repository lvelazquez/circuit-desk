// Our own-synth blocks against the card app's own code (circuit-hacks-rc tools/sd_app.html: projSynth,
// projFm, setProjOwn), run here from its source. Skipped without the upstream clone.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { HACKS_PATCHES } from "@circuit-desk/patch/hacks";
import * as L from "./layout.ts";
import { noisyProject } from "./testing.ts";
import { writeProjectOwnSynthBlocks } from "./ownsynth.ts";

/** circuit-hacks-rc beside this checkout (or beside the repository a worktree belongs to). */
function upstreamApp(): string {
  const env = process.env["CIRCUIT_HACKS_SD_APP"];
  if (env) return env;
  for (let d = import.meta.dirname; d !== dirname(d); d = dirname(d)) {
    const f = join(d, "circuit-hacks-rc", "tools", "sd_app.html");
    if (existsSync(f)) return f;
  }
  return "";
}
const HTML = upstreamApp();

interface Upstream {
  setProjOwn: (b: Uint8Array, t: number, pad: Uint8Array) => void;
  projSynth: (b: Uint8Array, t: number) => Uint8Array | null;
  projFm: (b: Uint8Array, t: number) => Uint8Array | null;
}

function load(): Upstream {
  const src = readFileSync(HTML, "utf8");
  const cut = (from: string, to: string): string => {
    const a = src.indexOf(from), z = src.indexOf(to, a + from.length);
    if (a < 0 || z < 0) throw new Error(`sd_app.html no longer has ${from} … ${to}`);
    return src.slice(a, z);
  };
  const consts = ["PADN = 172", "SYNTH0 = 0x2E4", "MIDI0 = 0x1A27C", "PAT = 0xCA8", "SETT = 0x380", "FM_AT = 100", "FM_LEN = 21", "EXT0 = 4096, RECN = 224, FPLEN = 216, FREC_SUM0 = 0x5A38"];
  for (const c of consts) if (!src.includes(c)) throw new Error(`sd_app.html no longer has ${c}`);
  const body = [
    `const ${consts.join(", ")};`,
    cut("function latin(", "const same = "),
    cut("function fmGet(", "\n}\n") + "\n}",
    cut("function fm8Rec(", "function fm8Get("),
    cut("function fm8Get(", "\n}\n") + "\n}",
    cut("function projSynth(", "const sameFm"),
    cut("const WT_BLK", "\n"),
    cut("function setProjOwn(", "function projectSounds("),
    "return { setProjOwn, projSynth, projFm };",
  ].join("\n");
  return new Function(body)() as Upstream;
}

describe.skipIf(!HTML)("own-synth blocks against sd_app.html", () => {
  it("writes the same 0xC6 and 0xC8 blocks, which its readers take; only the 0xCB block differs", () => {
    const up = load();
    for (const patch of HACKS_PATCHES) for (const t of [0, 1] as const) {
      const base = noisyProject(11);
      const ours = base.slice(), theirs = base.slice();
      writeProjectOwnSynthBlocks(ours, t, patch.pad, patch.fm8);
      const record = new Uint8Array(patch.pad.length + 224).fill(0xff);
      record.set(patch.pad);
      if (patch.fm8) record.set(patch.fm8, patch.pad.length);
      up.setProjOwn(theirs, t, record);

      // sd_app writes its older 0xCA block (or clears the tag); the firmware writes 0xCB (wtui.py c_wtsave).
      const wt = L.notePatternOffset(3, 5 + t) + L.SETT + 8;
      const differ = Array.from(ours).flatMap((v, i) => (v === theirs[i] ? [] : [i]));
      expect(differ.filter((i) => i < wt || i >= wt + 31), patch.id).toEqual([]);
      expect(Array.from(ours.subarray(wt, wt + 31)), patch.id).toEqual([0xcb, t, ...patch.pad.subarray(142, 171)]);

      expect(Array.from(up.projSynth(ours, t)!), patch.id).toEqual(Array.from(up.projSynth(theirs, t)!));
      if (patch.fm8) expect(Array.from(up.projFm(ours, t)!), patch.id).toEqual(Array.from(patch.fm8.subarray(4, 220)));
    }
  });
});
