"""Reference FM voices from the real code in emulation: the ARM's control tick (fm8arm's c_fm8run, in
Unicorn) writes an example patch's operator words, then DSP core 1's operator loop renders them.

    "$CT_HACKS/.venv/bin/python" -B tools/own-golden/fm.py [--out DIR]

The core 1 driver follows tools/emu_fm8_core1.py (circuit-hacks-rc, MIT, (c) 2026 Ghillermo).
Python for the same reason as render.py. It assembles upstream code, which writes the clone's assembler
cache, so CT_HACKS must be a COPY of circuit-hacks-rc (tools, stock, ctre), never the clone itself.
For each example FM patch (docs/patches/*.ctm): one voice, C3 (60), velocity 100, SHAPE neutral; after
`ticks` milliseconds the words are frozen and core 1 renders `blocks` blocks of 32 samples. The result
(fm.json) is firmware-derived and stays outside the repo.
"""
from __future__ import annotations

import argparse, json, math, os, struct, subprocess, sys, tempfile
from pathlib import Path

HACKS = Path(os.environ["CT_HACKS"])
OUT = Path.home() / "Circuit Desk" / "Firmware-derived" / "own-golden"
os.environ.setdefault("DSPTOOL", str(Path.home() / "Circuit Desk" / "dsp-tools" / "bin" / "dsptool"))
sys.dont_write_bytecode = True
sys.path.insert(0, str(HACKS / "tools"))
if (HACKS / ".git").exists():
    sys.exit("CT_HACKS must be a copy of circuit-hacks-rc, not the clone")

import emu_fm8arm as E  # noqa: E402
import fm8arm as A  # noqa: E402
import vcf21_dsp as VD  # noqa: E402
import granular_dsp as GD  # noqa: E402
import masterfx_dsp as G  # noqa: E402
import probe35_dsp as P5  # noqa: E402
import dsp56  # noqa: E402
from dsp_session import dsp_program  # noqa: E402
from dsptool_path import TOOL  # noqa: E402

NOTE, VEL, BLOCKS, PER = 60, 100, 96, 200
DRV, STOP, PASS = 0x3800, 0x3FF0, 0x3F80


def s24(v: int) -> int:
    return v - (1 << 24) if v & 0x800000 else v


def operator_words(params: bytes, ticks: int) -> list[int]:
    """The shared slot of core 1 ([increment, stamp, reset, N] + 12 words an operator) after `ticks` ms."""
    mu, lab, T, dsp, log = E.setup()
    E.call(mu, lab["c_fmst"])
    block, voice, slot = A.FM8R + A.TB0, A.FM8R + A.VT0, VD.FMB0
    inc = round(440 * 2 ** ((NOTE - 69) / 12) / 48000 * (1 << 24))
    dsp[VD.OSB0 + 11] = inc
    mu.mem_write(block, bytes(params))
    E.call(mu, lab["c_fmvz"], voice)
    for t in range(ticks):
        if t == 0:
            mu.mem_write(voice + A.V_NEW, b"\x01")
            mu.mem_write(voice + A.V_NOTE, bytes([NOTE]))
            mu.mem_write(voice + A.V_VEL, bytes([VEL]))
        E.call(mu, lab["c_fmctx"], slot, 0, 0, 0)
        mu.mem_write(A.CTX8 + A.C_GATE, struct.pack("<I", 1))
        mu.mem_write(A.CTX8 + A.C_DT, struct.pack("<I", 1))
        mu.mem_write(A.CTX8 + A.C_POLY, struct.pack("<I", 0))
        E.call(mu, lab["c_fm8run"], voice, block)
    n = dsp.get(slot + VD.F8_N, 4) or 4
    words = [inc, 0, 1, n]
    for k in range(8):
        at = slot + 16 * k
        if k < n:
            words += [dsp.get(at + off, 0) for off in (VD.F_R, VD.F_AMP, VD.F_K)]
            words += [dsp.get(at + VD.F8_M + j, 0) for j in range(8)] + [dsp.get(at + VD.F8_HC, 0)]
        else:
            words += [0] * 12
    return words


class Core1:
    def __init__(self):
        dsp56.use_shortx()
        GD.use_stereo()
        GD.FMC1 = True
        stock = (HACKS / "stock/circuittracks-firmware-4486-STOCK.bin").read_bytes()
        words = lambda b: [int.from_bytes(b[i:i + 3], "big") for i in range(0, len(b), 3)]
        GD.use_c1ms()
        GD.use_fm8()
        code1, labels = GD.core1_code(P5.C1_STOCK_WORDS, rl=0x40000, rn=0x10000)
        self.loop = labels["c1loop"]
        program = words(dsp_program(stock, 1)) + code1
        program += [0] * (0x4000 - len(program))
        # A driver in place of the stock loop (emu_fm8_core1.py): every PER passes, stamp slot 0 as
        # core 0 would, count the block and stop.
        program[0x10E:0x110] = [0x0AF080, DRV]
        code: list[int] = []
        emit = lambda *ls: code.extend(G.T(*ls))
        emit("move x:>$%x,a" % PASS, "move #>1,x0", "add x0,a", "move a1,x:>$%x" % PASS, "move #>%d,x0" % PER, "cmp x0,a")
        code += [0x0AF0A9, self.loop]
        emit("clr a", "move a,x:>$%x" % PASS, "move x:>$%x,a" % GD.CNT, "move a1,x:>$%x" % (GD.SHF + 1))
        emit("move #>1,x0", "add x0,a", "move a1,x:>$%x" % GD.CNT)
        code += [0x0AF080, STOP]
        program[DRV:DRV + len(code)] = code
        program[STOP] = 0
        self.program = program

    def render(self, slot: list[int]) -> list[float]:
        work = tempfile.mkdtemp(prefix="own-golden-fm-")
        try:
            pb = os.path.join(work, "p.bin")
            open(pb, "wb").write(b"".join((w & 0xFFFFFF).to_bytes(3, "big") for w in self.program))
            L = [f"LOADP {pb} 0", "MAX 400000000", "X %x %s" % (GD.SHF, " ".join("%06x" % (w & 0xFFFFFF) for w in slot))]
            for _ in range(BLOCKS):
                L += [f"PC {self.loop:x}", f"STOP {STOP:x}", "RUN", f"DUMPX {GD.OUTF:x} 32", f"DUMPX {GD.OUTF + GD.FNS * GD.FBS:x} 32"]
            script = os.path.join(work, "s.txt")
            open(script, "w").write("\n".join(L) + "\n")
            out = subprocess.run([TOOL, "run", script], capture_output=True, text=True).stdout
        finally:
            for f in Path(work).glob("*"):
                f.unlink()
            os.rmdir(work)
        rows = [[s24(int(x, 16)) / (1 << 23) for x in l.split(":", 1)[1].split()] for l in out.splitlines() if l.startswith("X") and ":" in l]
        if len(rows) != 2 * BLOCKS:
            raise RuntimeError(out[-600:])
        # At stop i (counted from 0) block i - 1 is complete, in the buffer of its parity; block 0 is silent.
        return [v for i in range(2, BLOCKS) for v in rows[2 * i + ((i - 1) & 1)]]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--patches", type=Path, default=Path(os.environ.get("CT_PATCHES", Path.home() / "Personal Repo/circuit-hacks-rc/docs/patches")))
    ap.add_argument("--out", type=Path, default=OUT)
    ap.add_argument("--ticks", type=int, default=30)
    ap.add_argument("--limit", type=int, default=99)
    args = ap.parse_args()
    files = [f for f in sorted(args.patches.glob("*.ctm")) if f.read_bytes()[172:176] == b"FM8\x01"][: args.limit]
    core = Core1()
    result = []
    for f in files:
        params = f.read_bytes()[176:176 + 216]
        samples = core.render(operator_words(params, args.ticks))
        result.append({"file": f.name, "note": NOTE, "velocity": VEL, "ticks": args.ticks, "samples": samples})
        print(f"{f.name:32} peak {max(abs(v) for v in samples):.4f}", flush=True)
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "fm.json").write_text(json.dumps(result))
    print(f"{len(result)} renders in {args.out / 'fm.json'}")


if __name__ == "__main__":
    main()
