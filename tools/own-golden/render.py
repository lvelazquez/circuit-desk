"""Reference renders of the CIRCUIT-HACKS own synth from its real DSP code, in emulation.

    "$CT_HACKS/.venv/bin/python" -B tools/own-golden/render.py [--build a7prot] [--out DIR]

Python, not TypeScript, because it imports the upstream builder modules (circuit-hacks-rc, MIT, (c) 2026
Ghillermo) for the memory layout and the program image, and drives their dsptool. It needs a local clone
(CT_HACKS), its built image under firmware/<build>/ and a dsptool (DSPTOOL). Always run with -B so
nothing is written inside the clone. The renders are firmware-derived: they go to
~/Circuit Desk/Firmware-derived/own-golden/ and are never committed.

Each scenario of scenarios.json is one track-1 voice run through the own synth's `vpre` routine on the
emulated core 0, block after block (32 samples at 48 kHz). tools/own-compare.ts renders the same
scenarios through the preview and compares. The FM scenarios are in fm.py.
"""
from __future__ import annotations

import argparse, json, math, os, random, subprocess, sys, tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
HACKS = Path(os.environ.get("CT_HACKS", Path.home() / "Personal Repo" / "circuit-hacks-rc"))
OUT = Path.home() / "Circuit Desk" / "Firmware-derived" / "own-golden"
os.environ.setdefault("DSPTOOL", str(Path.home() / "Circuit Desk" / "dsp-tools" / "bin" / "dsptool"))
sys.dont_write_bytecode = True
sys.path.insert(0, str(HACKS / "tools"))

from dsp_session import dsp_program  # noqa: E402
import vcf21_dsp as V  # noqa: E402
import granular_dsp as GD  # noqa: E402
import gentab as G  # noqa: E402
from dsptool_path import TOOL  # noqa: E402

N, RING, STUB = 32, 0x1000, 0x7000


def s24(v: int) -> int:
    v &= 0xFFFFFF
    return v - (1 << 24) if v & 0x800000 else v


def zone(p: int) -> tuple[int, int]:
    return (7 * p) >> 7, (7 * p) & 127


def load(build: str):
    d = HACKS / "firmware" / build
    img = next(d.glob("*.bin")).read_bytes()
    report = json.loads((d / "manifest.json").read_text())["report"]
    sp = dsp_program(img)
    return sp, int(report["sc16"]["dsp_labels"]["vpre"], 16)


def tables() -> list[tuple[str, int, list[int]]]:
    """The tables the DSP's own init generates; the run starts at vpre, so they are written here."""
    t = G.tables()
    at = dict(TATK=G.GEN_TATK, TDEC=G.GEN_TDEC, TEXP=G.GEN_TEXP)
    in_x = dict(TF=G.XT_TF, TINC=G.XT_TINC, TLFO=G.XT_TLFO)
    return [("p", at[k], t[k][1]) for k in at] + [("x", in_x[k], t[k][1]) for k in in_x]


def input_signal(kind: str, n: int, level: float) -> list[float]:
    if kind == "impulse":
        return [level if i == 64 else 0.0 for i in range(n)]    # past the preview's first-block fade-in
    if kind == "noise":
        r = random.Random(1)
        return [level * (2 * r.random() - 1) for _ in range(n)]
    freq = float(kind.split(":")[1])                      # "sine:220"
    return [level * math.sin(2 * math.pi * freq * i / 48000) for i in range(n)]


def render(sp: bytes, vpre: int, sc: dict) -> dict:
    codes = {int(k): v for k, v in sc.get("codes", {}).items()}
    blocks = sc.get("blocks", 128)
    release_at = sc.get("releaseBlock", blocks + 1)
    kind = sc.get("input")                                # None = the voice's own oscillators
    signal = input_signal(kind, blocks * N, sc.get("level", 0.25)) if kind else None

    blk = [0] * (2 * V.VBS)
    base = {1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 40, 7: 127, 8: 0, 9: 0, 10: 64, 11: 20, 12: 0, 15: 0}
    base.update({k: v for k, v in codes.items() if k <= 16})
    for code, v in base.items():
        if code not in (13, 16):
            blk[code + 1] = v & 0xFFFFFF
    fx_type, fx_pos = zone(codes.get(13, 0))
    f_type, f_pos = zone(codes.get(16, 0))
    blk[V.P_FXTYPE], blk[V.P_FXMOD], blk[V.P_FTYPE] = fx_type, fx_pos, f_type
    blk[V.ACT] = 1 if kind else 2
    blk[V.VEL], blk[V.NOTE], blk[V.GATE], blk[V.GNEW] = sc.get("velocity", 127), sc.get("note", 60), 1, 1

    osb = [0] * 144
    defaults = {17: 0, 18: 0, 19: 84, 20: 0}
    for code in range(17, 27):
        osb[code - 17] = codes.get(code, defaults.get(code, 0)) & 0xFFFFFF
    osb[V.KEYF_OFF] = f_pos
    osb[V.DFLAGS_OFF] = sc.get("dflags", 0)
    osb[V.NOTE2_OFF] = sc.get("note", 60)
    bit_zone, bit_pos = zone(codes.get(32, 0))
    os2 = [codes.get(code, {29: 84, 31: 64, 33: 64}.get(code, 0)) & 0xFFFFFF for code in range(27, 35)] + [bit_pos]
    os2[32 - 27] = bit_zone

    prog = bytearray(sp)
    work = tempfile.mkdtemp(prefix="own-golden-")
    try:
        pb = os.path.join(work, "p.bin")
        open(pb, "wb").write(prog)
        words = lambda sp_, a, vs: "%s %x %s" % (sp_.upper(), a, " ".join("%06x" % (v & 0xFFFFFF) for v in vs))
        L = [f"LOADP {pb} 0", words("p", STUB, [0x0BF080, vpre, 0x0C0000 | (STUB + 2)]), "MAX 400000000"]
        L += [words(*t) for t in tables()]
        L += [words("x", 0x3A, [N]), words("x", V.FLAGS, [0]), words("x", V.VB0, blk), words("x", V.OSB0, osb),
              words("x", V.OS2B0, os2), words("x", GD.RDOFS, [0x40]), words("x", GD.SOUT, [0] * 128), words("x", V.SIDE0, [0, 0])]
        for b in range(blocks):
            ring = [0] * (2 * N)
            if signal:
                for i in range(N):
                    ring[2 * i] = int(round(max(-1.0, min(0.9999999, signal[b * N + i])) * 0x800000))
            L += [words("y", V.RING_PTR, [RING]), words("y", RING, ring)]
            if b == release_at:
                L.append(words("x", V.VB0 + V.GATE, [0]))
            L += [f"PC {STUB:x}", f"STOP {STUB + 2:x}", "RUN", f"DUMPY {RING:x} {2 * N}", f"DUMPX {V.VB0 + V.ENV:x} 4"]
        script = os.path.join(work, "s.txt")
        open(script, "w").write("\n".join(L) + "\n")
        out = subprocess.run([TOOL, "run", script], capture_output=True, text=True).stdout
    finally:
        for f in Path(work).glob("*"):
            f.unlink()
        os.rmdir(work)

    rows: dict[str, list[list[int]]] = {"Y": [], "X": []}
    for line in out.splitlines():
        if line[:1] in rows and ":" in line:
            rows[line[:1]].append([int(x, 16) for x in line.split(":", 1)[1].split()])
    if len(rows["Y"]) != blocks:
        raise RuntimeError(f"{sc['name']}: {len(rows['Y'])} of {blocks} blocks\n{out[-600:]}")
    samples = [s24(v) / (1 << 23) for row in rows["Y"] for v in row[0::2]]
    state = [[s24(v) / (1 << 23) for v in row] for row in rows["X"]]
    return {"samples": samples, "env": [s[0] for s in state], "lfo": [s[3] for s in state]}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--build", default="a7prot")
    ap.add_argument("--out", type=Path, default=OUT)
    ap.add_argument("--only", help="a substring of the scenario names to render")
    args = ap.parse_args()
    G.use_xtab()
    G.use_xtf()  # where the current builds keep the generated tables
    sp, vpre = load(args.build)
    args.out.mkdir(parents=True, exist_ok=True)
    done = 0
    for sc in json.loads((HERE / "scenarios.json").read_text()):
        if args.only and args.only not in sc["name"]:
            continue
        r = render(sp, vpre, sc)
        (args.out / f"{sc['name']}.json").write_text(json.dumps(r))
        peak = max(abs(v) for v in r["samples"])
        print(f"{sc['name']:24} peak {peak:.4f}")
        done += 1
    print(f"{done} renders in {args.out}")


if __name__ == "__main__":
    main()
