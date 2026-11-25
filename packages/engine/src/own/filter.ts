// The track filter: DJ, LP 12, HP 12, band-pass, notch, LP 24, HP 24.
// Behaviour from circuit-hacks-rc (MIT, (c) 2026 Ghillermo): tools/vcf21_dsp.py:966-1031 (type, cutoff
// index, modulation, key follow) and :1849-1877 (the stages): the device's Chamberlin SVF, which runs at
// half scale inside and limits its band and high-pass states and its output.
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

/** One Chamberlin stage: low += f band; high = x / 2 - low - d band; band += f high; the output is doubled. */
class Chamberlin {
  private low = 0;
  private band = 0;

  reset(): void {
    this.low = this.band = 0;
  }

  /** One block in place. `f` = 2 sin(pi fc / fs), `d` = 1 / Q. */
  process(buf: Float32Array, n: number, f: number, d: number, mode: FilterMode): void {
    let low = this.low, band = this.band;
    for (let i = 0; i < n; i++) {
      low += f * band;
      const high = clamp(buf[i]! / 2 - low - d * band, -1, 1);
      band = clamp(band + f * high, -1, 1);
      const y = mode === "high" || mode === "high24" ? high : mode === "band" ? band : mode === "notch" ? low + high : low;
      buf[i] = clamp(2 * y, -1, 1);
    }
    // The low state is limited only where the device stores it, at the end of the block.
    this.low = clamp(low, -1, 1);
    this.band = band;
  }
}

export class TrackFilter {
  private readonly first = new Chamberlin();
  private readonly second = new Chamberlin();
  private mode: FilterMode = "off";
  private f = 0;
  private d = 1;

  reset(): void {
    this.first.reset();
    this.second.reset();
    this.mode = "off";
  }

  set(s: FilterSetting, res: number, sampleRate: number): void {
    this.mode = s.mode;
    if (s.mode === "off") return;
    this.f = 2 * Math.sin((Math.PI * cutoffHz(s.index)) / sampleRate);
    this.d = 1 / resonanceQ(res);
  }

  /** `n` is one control block or less. */
  process(buf: Float32Array, n: number): void {
    if (this.mode === "off") return;
    this.first.process(buf, n, this.f, this.d, this.mode);
    if (this.mode === "low24" || this.mode === "high24") this.second.process(buf, n, this.f, this.d, this.mode);
  }
}
