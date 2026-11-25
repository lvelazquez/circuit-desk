// The Master FX audio routines on one stereo frame at a time, with the coefficients given: the
// float version of the DSP56300 code in circuit-hacks-rc tools/masterfx_dsp.py (MIT, (c) 2026
// Ghillermo), compared with that code in emulation (tools/masterfx-golden). Values saturate at ±1
// as the DSP's accumulators do on a store. Pure: the worklet bundle imports it.
const FULL = 8_388_608;
const lim = (x: number): number => (x > 1 - 1 / FULL ? 1 - 1 / FULL : x < -1 ? -1 : x);

/** A stereo frame processed in place. */
export type Frame = [number, number];

/** Digitise: sample and hold every `n` frames, with the low `shift` bits (of 24) cleared (masterfx_dsp.py "dig"). */
export class Digitise {
  private count = 0;
  private left = 0;
  private right = 0;
  process(f: Frame, n: number, shift: number): void {
    if (--this.count <= 0) {
      const cut = (x: number): number => ((Math.floor(lim(x) * FULL) >> shift) << shift) / FULL;
      this.left = cut(f[0]);
      this.right = cut(f[1]);
      this.count = n;
    }
    f[0] = this.left;
    f[1] = this.right;
  }
}

/** Phaser: four first-order all-passes a channel, feedback and dry / wet (masterfx_dsp.py "pha"). */
export class Phaser {
  private readonly st = new Float64Array(16);
  private readonly last = new Float64Array(2);
  process(f: Frame, a: number, feedback: number, mix: number): void {
    const st = this.st;
    for (let c = 0; c < 2; c++) {
      const x = f[c]!;
      let v = lim(x + feedback * this.last[c]!);
      for (let s = 0; s < 4; s++) {
        const k = c * 8 + s * 2;
        const x1 = st[k]!, y1 = st[k + 1]!;
        st[k] = v;
        v = lim(x1 + a * lim(v - y1));
        st[k + 1] = v;
      }
      this.last[c] = v;
      f[c] = lim(x + mix * lim(v - x));
    }
  }
  reset(): void { this.st.fill(0); this.last.fill(0); }
}

/** Auto-Filter: a Chamberlin state-variable filter, input halved and output doubled (masterfx_dsp.py "afl"). */
export class AutoFilter {
  private readonly st = new Float64Array(4);
  process(f: Frame, freq: number, q: number, highPass: boolean): void {
    for (let c = 0; c < 2; c++) {
      const band = this.st[2 * c + 1]!;
      const low = lim(this.st[2 * c]! + freq * band);
      const high = lim(f[c]! / 2 - low - q * band);
      this.st[2 * c] = low;
      this.st[2 * c + 1] = lim(band + freq * high);
      f[c] = lim(2 * (highPass ? high : low));
    }
  }
  reset(): void { this.st.fill(0); }
}

/** Gater: a gain that glides to its target, one step a frame (masterfx_dsp.py "gat"). */
export class Gater {
  gain = 1 - 1 / FULL;
  process(f: Frame, target: number, k: number): void {
    this.gain = lim(this.gain + k * (target - this.gain));
    f[0] *= this.gain;
    f[1] *= this.gain;
  }
  reset(): void { this.gain = 1 - 1 / FULL; }
}
