// The track effect: soft, hard, fold, wavefold, ring, comb, chorus.
// Behaviour from circuit-hacks-rc (MIT, (c) 2026 Ghillermo): tools/vcf21_dsp.py:1780-1848.
// The position inside the type's zone is each type's parameter (vcf21.py:429-432).
import { CHORUS_CENTRE, CHORUS_DEPTH, COMB_MIX, clamp, cutoffHz, lfoFreeHz, zonePosition, zoneType } from "./params.ts";

/** One channel of the effect. The delay lines are allocated once and keep their tails. */
export class Effect {
  private readonly comb: Float32Array;
  private readonly chorus: Float32Array;
  private combAt = 0;
  private chorusAt = 0;
  private chorusPhase = 0;
  private ringS = 0;
  private ringC = 0.75;
  private readonly sampleRate: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    const scale = Math.max(1, sampleRate / 48000);
    this.comb = new Float32Array(Math.ceil(256 * scale) + 2);
    this.chorus = new Float32Array(Math.ceil(512 * scale) + 2);
  }

  reset(): void {
    this.comb.fill(0);
    this.chorus.fill(0);
    this.combAt = this.chorusAt = 0;
    this.chorusPhase = 0;
    this.ringS = 0;
    this.ringC = 0.75;
  }

  /** `amount` is code 9, `typeCode` the raw code 13. */
  process(buf: Float32Array, n: number, amount: number, typeCode: number): void {
    if (amount <= 0) return;
    const a = amount / 128, type = zoneType(typeCode), pos = zonePosition(typeCode);
    const drive = 1 + 16 * a, scale = this.sampleRate / 48000;
    if (type <= 1) {
      const ceiling = 0.25 + 0.75 * (pos / 128);
      for (let i = 0; i < n; i++) {
        let u = clamp(clamp(buf[i]! * drive, -1, 1), -ceiling, ceiling);
        if (type === 0) u = 1.5 * u - 0.5 * u * u * u;
        buf[i] = u;
      }
    } else if (type <= 3) {
      // Fold: one reflection at the fold point. Wavefold: point 0.5 with a bias.
      const p = type === 2 ? 0.25 + 0.75 * (pos / 128) : 0.5;
      const bias = type === 2 ? 0 : (pos - 64) / 128;
      for (let i = 0; i < n; i++) {
        let u = clamp(buf[i]! * drive, -1, 1) + bias;
        if (u > p) u = 2 * p - u;
        else if (u < -p) u = -2 * p - u;
        buf[i] = clamp(u, -1, 1);
      }
    } else if (type === 4) {
      // A magic-circle sine at a cutoff-table frequency, mixed by the amount.
      const k = 2 * Math.sin((Math.PI * cutoffHz(pos >> 1)) / this.sampleRate);
      for (let i = 0; i < n; i++) {
        this.ringS += k * this.ringC;
        this.ringC -= k * this.ringS;
        buf[i] = buf[i]! * (1 + a * (this.ringS - 1));
      }
    } else if (type === 5) {
      const g = COMB_MIX * a, size = this.comb.length;
      const d = clamp(Math.round((255 - 2 * pos) * scale), 1, size - 1);
      for (let i = 0; i < n; i++) {
        const y = clamp((1 - g) * buf[i]! + g * this.comb[(this.combAt + size - d) % size]!, -1, 1);
        this.comb[this.combAt] = y;
        this.combAt = (this.combAt + 1) % size;
        buf[i] = y;
      }
    } else {
      const size = this.chorus.length, step = lfoFreeHz(pos / 2) / this.sampleRate;
      for (let i = 0; i < n; i++) {
        this.chorusPhase += step;
        this.chorusPhase -= Math.floor(this.chorusPhase);
        // The device's phase is signed and starts at zero, so the triangle starts at its low end.
        const tri = 2 * (1 - Math.abs(2 * this.chorusPhase - 1)) - 1;
        const delay = clamp((CHORUS_CENTRE + CHORUS_DEPTH * tri) * scale, 1, size - 2);
        const x = buf[i]!;
        this.chorus[this.chorusAt] = x;
        let at = this.chorusAt - delay;
        if (at < 0) at += size;
        const j = Math.floor(at), f = at - j;
        const wet = this.chorus[j]! + (this.chorus[(j + 1) % size]! - this.chorus[j]!) * f;
        this.chorusAt = (this.chorusAt + 1) % size;
        buf[i] = x + (a * (wet - x)) / 2;
      }
    }
  }
}
