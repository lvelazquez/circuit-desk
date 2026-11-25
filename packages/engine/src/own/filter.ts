// The track filter: DJ, LP 12, HP 12, band-pass, notch, LP 24, HP 24.
// Behaviour from circuit-hacks-rc (MIT, (c) 2026 Ghillermo): tools/vcf21_dsp.py:966-1031 (type, cutoff
// index, modulation, key follow) and :1849-1877 (the stages). The device's filter is a Chamberlin SVF;
// the shared TPT SVF stands in for it with the same cutoff and Q.
import { Svf } from "../nova/dsp.ts";
import type { SvfMode } from "../nova/dsp.ts";
import { clamp, cutoffHz, resonanceQ, zonePosition, zoneType } from "./params.ts";

export type FilterMode = "off" | "low" | "high" | "band" | "notch" | "low24" | "high24";
const TYPED: readonly FilterMode[] = ["off", "low", "high", "band", "notch", "low24", "high24"];

export interface FilterSetting {
  mode: FilterMode;
  /** Position in the 64-step cutoff table, with all modulation. */
  index: number;
}

/**
 * Mode and cutoff index from the knobs. `ftype` is the raw code 16 (type and key follow), `env` and
 * `lfo` the modulators, `note` the played note (the mean of both with two oscillators).
 */
export function filterSetting(
  out: FilterSetting, ftype: number, filt: number, envf: number, lfof: number, env: number, lfo: number, note: number,
): FilterSetting {
  const type = zoneType(ftype);
  const mod = envf * env + lfof * lfo + ((note - 60) * zonePosition(ftype)) / 128;
  let base: number;
  if (type === 0) {
    // DJ: left of the centre closes a low-pass, right opens a high-pass; the centre is off.
    if (filt > 2) { out.mode = "high"; base = filt; }
    else if (filt < -2) { out.mode = "low"; base = filt + 64; }
    else if (envf !== 0 || lfof !== 0) { out.mode = "low"; base = 63; }
    else { out.mode = "off"; base = 63; }
  } else {
    out.mode = TYPED[type]!;
    base = (filt + 64) / 2;
  }
  out.index = clamp(base + mod, 0, 63);
  return out;
}

export class TrackFilter {
  private readonly first = new Svf();
  private readonly second = new Svf();
  private mode: FilterMode = "off";

  reset(): void {
    this.first.reset();
    this.second.reset();
    this.mode = "off";
  }

  set(s: FilterSetting, res: number, sampleRate: number): void {
    this.mode = s.mode;
    if (s.mode === "off") return;
    const hz = cutoffHz(s.index), q = resonanceQ(res);
    this.first.set(hz, q, sampleRate);
    this.second.set(hz, q, sampleRate);
  }

  process(buf: Float32Array, n: number): void {
    const mode = this.mode;
    if (mode === "off") return;
    const kind: SvfMode = mode === "band" ? "band" : mode === "high" || mode === "high24" ? "high" : "low";
    const twice = mode === "low24" || mode === "high24";
    for (let i = 0; i < n; i++) {
      const x = buf[i]!;
      let y: number;
      // Low + high is the notch; both come from the same state, so run the stage once.
      if (mode === "notch") {
        y = this.first.process(x, "low");
        y += this.second.process(x, "high");
      } else {
        y = clamp(this.first.process(x, kind), -1, 1);
        if (twice) y = this.second.process(y, kind);
      }
      buf[i] = clamp(y, -1, 1);
    }
  }
}
