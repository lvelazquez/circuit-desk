// Our tables and layouts against the firmware builder's own constants (circuit-hacks-rc tools/*.py),
// imported read-only. Skipped without the upstream clone or python3.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { ARP_ORDERS, playOrderSteps } from "./hacks.ts";
import { writeChainMode, writeChainRule, writeSceneChainSettings } from "./hacksedit.ts";
import * as L from "./layout.ts";
import { openProject } from "./project.ts";
import { blankProject } from "./testing.ts";

/** circuit-hacks-rc/tools beside this checkout (or beside the repository a worktree belongs to). */
function upstreamTools(): string {
  for (let d = import.meta.dirname; d !== dirname(d); d = dirname(d)) {
    const f = join(d, "circuit-hacks-rc", "tools");
    if (existsSync(join(f, "stepmod.py"))) return f;
  }
  return "";
}
const TOOLS = upstreamTools();
const havePython = (): boolean => { try { execFileSync("python3", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } };

// The builders import the firmware toolchain (capstone and more), so their constants are read from
// the source's syntax tree instead: nothing of theirs is executed.
const EXTRACT = `
import ast, json, sys
def constants(path):
    out = {}
    for node in ast.parse(open(path, encoding="utf-8").read()).body:
        if not isinstance(node, ast.Assign):
            continue
        for target in node.targets:
            names = target.elts if isinstance(target, ast.Tuple) else [target]
            values = node.value.elts if isinstance(target, ast.Tuple) and isinstance(node.value, ast.Tuple) else [node.value]
            for name, value in zip(names, values):
                try:
                    out.setdefault(name.id, ast.literal_eval(value))
                except (ValueError, AttributeError):
                    pass
    return out
print(json.dumps({m: constants(sys.argv[1] + "/" + m + ".py") for m in sys.argv[2:]}))
`;
const constants = (...modules: string[]): Record<string, Record<string, unknown>> =>
  JSON.parse(execFileSync("python3", ["-B", "-I", "-c", EXTRACT, TOOLS, ...modules], { encoding: "utf8" })) as Record<string, Record<string, unknown>>;

describe.skipIf(!TOOLS || !havePython())("against the builder's constants", () => {
  it("has the release candidates' dynamics and mutate tables and step bytes", () => {
    const { stepmod, mutate39, drumpat } = constants("stepmod", "mutate39", "drumpat");
    // DYN2 is what use_dyn2 (in every release candidate) puts in place of DYN.
    const dyn = [[0, 0, 0, 0], [-2, 2, 0, 0], [-2, 2, 0, 32], [0, 0, 0, 32], [-1, 3, 0, 32], [-1, 3, 0, 0], [0, 0, -32, 32], [0, 0, -32, 64]];
    expect(stepmod!["DYN2"]).toEqual(dyn);
    expect(drumpat!["DYN"]).toEqual(dyn);
    // Scale chance in the high nibble, octave in the low one, in sixteenths.
    expect(mutate39!["CHANCE"]).toEqual([[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [0, 2], [4, 0], [8, 4]].map(([scale, octave]) => (scale! << 4) | octave!));
    expect(drumpat!["MUT"]).toEqual([[0, 0], [0, 4], [4, 0], [2, 2]]);   // (another row, inside the row)
    expect([stepmod!["STEP_BYTE"], stepmod!["SH_FREQ"], stepmod!["SH_DYN"], mutate39!["STEP_LEVEL"]]).toEqual([3, 0, 4, 2]);
    expect([drumpat!["DQ_OFF"], drumpat!["O_FLAG"]]).toEqual([0x88, 998]);
  });

  it("has the arpeggiator's blocks, orders and modifier tables", () => {
    const { arp } = constants("arp");
    const word = (s: string): number => [...s].reduce((v, c, i) => v + c.charCodeAt(0) * 256 ** i, 0);
    expect([arp!["O_BLK"], arp!["O_MBLK"], arp!["SIG"], arp!["SIG_M"], arp!["SUMX"]]).toEqual([280, 320, word("ARP1"), word("ARM1"), 0x5a]);
    expect(ARP_ORDERS.map((o) => ({ up: "M_UP", down: "M_DOWN", pingpong: "M_PP", random: "M_RND", fractal: "M_FRAC", deconstructed: "M_DEC" })[o]).map((k) => arp![k])).toEqual([0, 1, 2, 3, 4, 5]);
    // The tables our labels and playback follow.
    expect([arp!["OCT_UP"], arp!["OCT_T"], arp!["GROOVE"], arp!["RESET_N"]]).toEqual([[[0], [0, 1], [-1, 0, 1], [-1, 0, 1, 2]], [0, 1, 3, 4], [[6, 6], [6, 9], [8, 4], [6, 6]], [0, 1, 3, 5]]);
  });

  it("signs the chain block and places the rules as the builder's own functions do", () => {
    // patchain.py's checksum and rule_offset are plain Python: they run here by themselves.
    const run = `
import ast, json, sys
tree = ast.parse(open(sys.argv[1] + "/patchain.py", encoding="utf-8").read())
env = {}
for node in tree.body:
    if isinstance(node, ast.FunctionDef) and node.name in ("checksum", "rule_offset"):
        exec(compile(ast.Module([node], []), "patchain", "exec"), env)
    elif isinstance(node, ast.Assign) and any(getattr(t, "id", "") in ("P_SUM", "REC_SYNTH", "SET_NOTE") for target in node.targets for t in ([target] + list(getattr(target, "elts", [])))):
        exec(compile(ast.Module([node], []), "patchain", "exec"), env)
tail = list(bytes.fromhex(sys.argv[2]))
print(json.dumps({"sum": env["checksum"](tail), "offsets": [env["rule_offset"](t, p) for t in range(8) for p in range(8)]}))
`;
    let p = writeChainRule(openProject(blankProject()), 0, 0, { times: 2, b: 1, c: null });
    p = writeSceneChainSettings(writeChainMode(p, true), 15, { chainMode: true, repeats: 8 });
    const tail = p.bytes.subarray(L.TAIL, L.TAIL + 48);
    const got = JSON.parse(execFileSync("python3", ["-B", "-I", "-c", run, TOOLS, Buffer.from(tail).toString("hex")], { encoding: "utf8" })) as { sum: number; offsets: number[] };
    expect(got.sum).toBe(tail[4]);
    got.offsets.forEach((offset, k) => {
      const t = Math.floor(k / 8), i = k % 8;
      expect(offset).toBe((t < 4 ? L.notePatternOffset(t, i) + L.SETT : L.drumPatternOffset(t - 4, i) + L.DSETT) + 4);
    });
  });

  it("has the play orders' values and the deconstructed order", () => {
    const { playmode } = constants("playmode");
    expect([playmode!["M_FRAC"], playmode!["M_DEC"]]).toEqual([1, 2]);
    // DIAG is built by a comprehension (playmode.py:50): the same walk as ours for one half.
    expect(playOrderSteps("deconstructed", 0, 15)).toEqual([0, 1, 2, 3].flatMap((d) => [0, 1, 2, 3].map((r) => r * 4 + ((r + d) % 4))));
  });
});
