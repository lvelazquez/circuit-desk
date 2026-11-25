"""Reference renders of CIRCUIT-HACKS' Master FX from the built release-candidate DSP code, in emulation.

    python3 -B tools/masterfx-golden/render.py [--build r416] [--out DIR]

Python, not TypeScript, because it imports the upstream builder modules (circuit-hacks-rc, MIT, (c) 2026
Ghillermo) for the memory layout and knob tables, and drives their dsptool. It needs a local clone
(CT_HACKS), its built image firmware/<build>/ and a dsptool (DSPTOOL). Run with -B so nothing is
written inside the clone. The renders are firmware-derived: they go to
~/Circuit Desk/Firmware-derived/masterfx-golden/ and are never committed.
packages/engine/src/masterfx/golden.test.ts compares the preview's DSP with them (skipped without them).
"""
from __future__ import annotations

import argparse, json, math, os, subprocess, sys, tempfile, types
from pathlib import Path

HACKS = Path(os.environ.get("CT_HACKS", Path.home() / "Personal Repo" / "circuit-hacks-rc"))
OUT = Path.home() / "Circuit Desk" / "Firmware-derived" / "masterfx-golden"
os.environ.setdefault("DSPTOOL", str(Path.home() / "Circuit Desk" / "dsp-tools" / "bin" / "dsptool"))
sys.dont_write_bytecode = True
sys.path.insert(0, str(HACKS / "tools"))
# The builder modules import ARM tools at load; only their pure tables and constants are used here.
for name in ("capstone", "unicorn", "unicorn.arm_const"):
    stub = types.ModuleType(name)
    stub.__getattr__ = lambda attr: type(attr, (), {"__init__": lambda self, *a, **k: None, "__getattr__": lambda self, n: 0})  # type: ignore[attr-defined]
    sys.modules.setdefault(name, stub)

import masterfx_dsp as G  # noqa: E402
import granular_dsp as GD  # noqa: E402
import build_sc17 as S  # noqa: E402
from dsp56 import jmp, jsr, to_bytes  # noqa: E402
from dsptool_path import TOOL  # noqa: E402

N, STUB, BASE = 32, 0x7000, 0x08010000
RL, RN = 0x40000, 0x10000


def program(img: bytes, core: int) -> bytes:
    """A core's mode-0 program block, through the ARM pointer table (as tools/dsp_session.py does)."""
    a = int.from_bytes(img[0x08029700 - BASE + 8 * core:][:4], "little") - BASE
    n = int.from_bytes(img[a:a + 3], "big")
    return img[a + 6:a + 6 + 3 * n]


def run(prog: bytes, call: int, mem, dumps, regs=()):
    d = tempfile.mkdtemp()
    (Path(d) / "p.bin").write_bytes(prog)
    stub = list(regs) + jsr(call) + jmp(STUB + len(regs) + 2)
    lines = [f"LOADP {d}/p.bin 0", "P %x %s" % (STUB, " ".join("%06x" % x for x in stub))]
    lines += ["%s %x %s" % (sp, addr, " ".join("%06x" % (x & 0xFFFFFF) for x in ws)) for sp, addr, ws in mem]
    lines += [f"PC {STUB:x}", f"STOP {STUB + len(regs) + 2:x}", "MAX 2000000", "RUN"]
    lines += [f"DUMPX {addr:x} {n}" for addr, n in dumps]
    script = Path(d) / "s.txt"
    script.write_text("\n".join(lines) + "\n")
    out = subprocess.run([TOOL, "run", str(script)], capture_output=True, text=True).stdout
    res = {}
    for line in out.splitlines():
        if line.startswith("X ") and ":" in line and "get@" not in line:
            k, v = line.split(":", 1)
            res[int(k.split()[1], 16)] = [int(x, 16) for x in v.split()]
    for f in ("p.bin", "s.txt"):
        (Path(d) / f).unlink()
    os.rmdir(d)
    assert all(a in res for a, _ in dumps), out[-2000:]
    return res


def s24(v: int) -> float:
    v &= 0xFFFFFF
    return (v - (1 << 24) if v & 0x800000 else v) / 8388608


def signal(i: int) -> tuple[int, int]:
    """The input, the same formula in the test: two sines."""
    l = 0.4 * math.sin(2 * math.pi * 220 * i / 48000) + 0.2 * math.sin(2 * math.pi * 3100 * i / 48000)
    r = 0.5 * math.sin(2 * math.pi * 523 * i / 48000)
    return int(round(l * 8388608)) & 0xFFFFFF, int(round(r * 8388608)) & 0xFFFFFF


def effects(img: bytes, hook: int) -> list[dict]:
    prog, t = program(img, 0), S.tables()
    blocks = 24
    scenarios = [
        ("gater", {"on": 1 << G.B_GATE}, {"depth": 100, "smooth": 40}),
        ("digitise", {"on": 1 << G.B_DIG}, {"rate": 70, "bits": 90}),
        ("phaser", {"on": 1 << G.B_PH}, {"index": 70, "feedback": 100, "mix": 90}),
        ("lowpass", {"on": 1 << G.B_AF}, {"index": 60, "q": 100}),
        ("highpass", {"on": (1 << G.B_AF) | (1 << G.B_HP)}, {"index": 80, "q": 40}),
        ("chain", {"on": (1 << G.B_GATE) | (1 << G.B_DIG) | (1 << G.B_PH) | (1 << G.B_AF)},
         {"depth": 80, "smooth": 20, "rate": 40, "bits": 50, "index": 60, "q": 64, "feedback": 64, "mix": 64}),
    ]
    out = []
    state = [(G.G_CUR, 1), (G.AF_ST, 4), (G.DG_CNT, 3), (G.PH_LAST, 2), (G.PH_ST, 16)]
    for name, cfg, k in scenarios:
        c = {}
        if "depth" in k: c.update(floor=t["GOFF"][k["depth"]], smooth=t["GK"][k["smooth"]])
        if "rate" in k: c.update(hold=t["DGN"][k["rate"]], mask=t["DGM"][k["bits"]])
        if "feedback" in k: c.update(feedback=t["PHFB"][k["feedback"]], mix=t["MIX"][k["mix"]])
        if "index" in k:
            c.update(a=t["PHTAB"][k["index"]], freq=t["AFTAB"][k["index"]])
            if "q" in k: c.update(q=t["AFQ"][k["q"]])
        held = {G.G_CUR: [0x7FFFFF], G.AF_ST: [0] * 4, G.DG_CNT: [0] * 3, G.PH_LAST: [0] * 2, G.PH_ST: [0] * 16}
        result: list[float] = []
        for b in range(blocks):
            # The gate closes at block 8 and opens again at block 16.
            target = c.get("floor", 0x7FFFFF) if 8 <= b < 16 else 0x7FFFFF
            buf = [v for i in range(N) for v in signal(b * N + i)]
            mem = [("X", 0x3A, [N]), ("X", G.BUF, buf), ("X", G.FX_ON, [cfg["on"]]),
                   ("X", G.G_TGT, [target]), ("X", G.G_K, [c.get("smooth", 0)]),
                   ("X", G.AF_F, [c.get("freq", 0), c.get("q", 0)]),
                   ("X", G.DG_N, [c.get("hold", 1), c.get("mask", 0xFFFFFF)]),
                   ("X", G.PH_A, [c.get("a", 0), c.get("feedback", 0), c.get("mix", 0)])]
            mem += [("X", addr, ws) for addr, ws in held.items()]
            res = run(prog, hook, mem, [(G.BUF, 2 * N)] + state)
            held = {addr: res[addr] for addr, _ in state}
            result += [s24(v) for v in res[G.BUF]]
        out.append({"name": name, "knobs": k, "coeffs": {key: (v if key == "hold" or key == "mask" else s24(v)) for key, v in c.items()}, "out": result})
    return out


def glitch(img: bytes, label: int) -> list[dict]:
    # The ring is at X:$340000 on the device, past dsptool's 512 K words (and it reads Y memory): the routine's ring constants are
    # patched to a 64 K-frame ring at X:$40000 for the run (same code otherwise).
    words = program(img, 1)
    prog_words = [int.from_bytes(words[i:i + 3], "big") for i in range(0, len(words), 3)]
    # (the value, the opcode before it): and #>$1ffff / or #>$340000 / move #>$20000,n4. The fade step has the
    # same value as the mask, so the opcode matters.
    swap = {(GD.RN - 1, 0x0140C6): RN - 1, (GD.RL, 0x0140C2): RL, (GD.RN, 0x74F400): RN}
    patched = 0
    for i in range(label, label + 0x1A0):
        new = swap.get((prog_words[i], prog_words[i - 1]))
        if new is not None:
            prog_words[i] = new
            patched += 1
    assert patched == 9, patched
    prog = to_bytes(prog_words)
    blocks, w0, filled = 150, 6000, 14000
    left = [int(round(0.5 * math.sin(2 * math.pi * 330 * i / 48000) * 8388608)) for i in range(filled)]
    right = [int(round((i % 997) / 997 * 0.5 * 8388608)) for i in range(filled)]
    scenarios = [("continuous", (127, 127, 2, 0)), ("repeat", (127, 30, 2, 0)), ("half", (92, 40, 2, 0)),
                 ("backwards", (30, 45, 3, 0)), ("chaos", (127, 20, 3, 60)), ("overload", (127, 127, 2, 110))]
    out = []
    for name, k in scenarios:
        gs, rng, result = [0] * 16, [0x1234], []
        for b in range(blocks):
            mem = [("X", GD.GS, gs), ("X", GD.RNG, rng), ("X", GD.WR, [w0 + b * N]), ("X", GD.GIN, [GD.GMAGIC, *k]),
                   ("Y", RL, left), ("Y", RL + RN, right)]
            res = run(prog, label, mem, [(GD.GS, 16), (GD.RNG, 1), (GD.GOUT, 2 * N)], regs=[0x61F400, GD.GOUT])
            gs, rng = res[GD.GS], res[GD.RNG]
            result += [s24(v) for v in res[GD.GOUT]]
        out.append({"name": name, "knobs": k, "write": w0, "filled": filled, "seed": 0x1234, "out": [round(v, 7) for v in result]})
        print("glitch", name, "peak %.3f" % max(abs(v) for v in result))
    return out


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--build", default="r416")
    p.add_argument("--out", type=Path, default=OUT)
    a = p.parse_args()
    d = HACKS / "firmware" / a.build
    img = next(d.glob("*.bin")).read_bytes()
    report = json.loads((d / "manifest.json").read_text())["report"]
    data = {"build": a.build, "effects": effects(img, int(report["sc16"]["dsp_labels"]["fx_hook"], 16)),
            "glitch": glitch(img, int(report["granular"]["labels"]["glitch"], 16))}
    a.out.mkdir(parents=True, exist_ok=True)
    (a.out / "golden.json").write_text(json.dumps(data))
    print("wrote", a.out / "golden.json")


if __name__ == "__main__":
    main()
