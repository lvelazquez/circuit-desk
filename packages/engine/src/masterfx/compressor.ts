// A stand-in for the stock master compressor, which the mod's Sidechain view gives attack and release
// knobs (circuit-hacks-rc tools/compkn.py:1-14: the threshold and ratio are constants of the stock DSP
// program). ESTIMATED: threshold, ratio and both time curves are this app's, not read from the device.
import type { Frame } from "./dsp.ts";

export const THRESHOLD = 0.25; // -12 dBFS
export const RATIO = 4;
/** 0.2 ms .. 100 ms. */
export const attackMs = (k: number): number => 0.2 * 500 ** (k / 127);
/** 20 ms .. 1 s. */
export const releaseMs = (k: number): number => 20 * 50 ** (k / 127);

export class Compressor {
  private gain = 1;
  private readonly sr: number;
  private fall = 0;
  private rise = 0;
  constructor(sr: number) { this.sr = sr; this.set(0, 0); }
  set(attack: number, release: number): void {
    this.fall = 1 - Math.exp(-1000 / (attackMs(attack) * this.sr));
    this.rise = 1 - Math.exp(-1000 / (releaseMs(release) * this.sr));
  }
  process(f: Frame): void {
    const peak = Math.max(Math.abs(f[0]), Math.abs(f[1]));
    const want = peak > THRESHOLD ? (peak / THRESHOLD) ** (1 / RATIO - 1) : 1;
    this.gain += (want - this.gain) * (want < this.gain ? this.fall : this.rise);
    f[0] *= this.gain;
    f[1] *= this.gain;
  }
  reset(): void { this.gain = 1; }
}
