// Master FX on the master bus, as the RC4.x builds run it: the Glitch engine first (it records the
// incoming master and replaces it), then Digitise → Phaser → Auto-Filter → Gater, then the master
// compressor. Their parameters are worked out every block as the ARM's service tick does
// (tools/build_sc17.py c_fxtick; MIT, (c) 2026 Ghillermo; the tick's rate is not measured). The FX
// sequencer of MIDI 1 / 2 adds its effects on top (tools/vcf21.py c_fsqbits, build_sc17.py c_fsqfx).
// Pure: the worklet bundle imports it.
import * as P from "./params.ts";
import { Compressor } from "./compressor.ts";
import { AutoFilter, Digitise, Gater, Phaser, type Frame } from "./dsp.ts";
import { Glitch } from "./glitch.ts";
import { activePads, gestureOn, SLOT_GESTURE, SLOT_COUNT, type MasterFxState } from "./state.ts";

const BLOCK = 32;
type Slots = MasterFxState["slots"];

/** One of the bottom-row slots a random step can play: all of them that play something (build_sc17.py:1305-1320). */
export function fxSeqRandom(slots: Slots, tick: number): number {
  const play = [0, 1, 2, 3, 4, 5].filter((j) => j >= SLOT_COUNT || !slots[j] || slots[j]!.effect <= P.PAD_GLITCH || slots[j]!.effect === SLOT_GESTURE);
  const seed = Math.imul(tick, 0x9e3779b1) >>> 24;
  return play[(seed * play.length) >>> 8]!;
}

interface Event { frame: number; track: number; value: number }

export class MasterFx {
  readonly sr: number;
  readonly glitch = new Glitch();
  private readonly digitise = new Digitise();
  private readonly phaser = new Phaser();
  private readonly filter = new AutoFilter();
  private readonly gater = new Gater();
  private readonly compressor: Compressor;
  private state: MasterFxState;
  /** The live knobs: the state's, and whatever a sequencer step's slot copied over them. */
  private knobs: number[];
  private gestureKnobs: number[];
  private bpm = 120;
  /** The frame the transport started at, or null while stopped. */
  private origin: number | null = null;
  private queue: Event[] = [];
  /** The sequencer value each of MIDI 1 / 2 holds now (0 = none). */
  private seq = [0, 0];
  private seqPads = 0;
  private seqGesture = false;
  private block = 0;
  /** Which knob sets run, and the frame each started (the LFOs start there). */
  private sets = 0;
  private readonly since = new Float64Array(5);
  private gesture: { phase: 0 | 1 | 2; from: number } = { phase: 0, from: 0 };
  private pads = 0;
  private glitching = false;
  private gateTarget = 1;
  private gateK = 0;
  private freq = 0;
  private q = 0;
  private phaserA = 0;
  private hold = 1;
  private shift = 0;
  private readonly frame: Frame = [0, 0];
  /** False passes the master through (the app's FX switch). */
  enabled = true;

  constructor(sr: number, state: MasterFxState) {
    this.sr = sr;
    this.compressor = new Compressor(sr);
    this.state = state;
    this.knobs = [...state.knobs];
    this.gestureKnobs = [...state.gestureKnobs];
    this.compressor.set(state.compressor.attack, state.compressor.release);
  }

  /** A new snapshot from the panel. Only knobs it changed overwrite what a sequencer step copied. */
  set(next: MasterFxState): void {
    next.knobs.forEach((v, i) => { if (v !== this.state.knobs[i]) this.knobs[i] = v; });
    next.gestureKnobs.forEach((v, i) => { if (v !== this.state.gestureKnobs[i]) this.gestureKnobs[i] = v; });
    if (next.compressor.on && !this.state.compressor.on) this.compressor.reset();
    this.state = next;
    this.compressor.set(next.compressor.attack, next.compressor.release);
    this.block = 0;
  }

  setBpm(bpm: number): void { this.bpm = Math.max(1, bpm); }
  setOrigin(frame: number): void { this.origin = frame; }
  /** The transport stopped: the sequencer lets go. */
  stop(): void { this.queue = []; this.seq = [0, 0]; this.origin = null; this.block = 0; }

  /**
   * From `frame`, MIDI 1 (0) or 2 (1)'s step holds `value`: 0 nothing, 1–6 pads 26–31, 7 (or 15, the
   * arrangement's mark for a following step) random (vcf21.py c_fsqbits).
   */
  sequence(frame: number, track: number, value: number): void {
    let i = this.queue.length;
    while (i > 0 && this.queue[i - 1]!.frame > frame) i--;
    this.queue.splice(i, 0, { frame, track, value });
  }

  /** The effects and the gesture the sequencer asks for now; a slot's knob copy becomes the live knobs. */
  private sequencer(): void {
    this.seqPads = 0;
    this.seqGesture = false;
    const slots = this.state.slots;
    for (const value of this.seq) {
      if (!value) continue;
      const j = value - 1;
      if (j >= SLOT_COUNT) { this.seqGesture = true; continue; }
      const slot = slots[j];
      // An empty slot plays the effect at the top of its column, with that effect's knobs (use_fsqdef).
      if (!slot) { this.seqPads |= 1 << j; continue; }
      if (slot.effect === SLOT_GESTURE) { slot.knobs.forEach((v, k) => { this.gestureKnobs[k] = v; }); this.seqGesture = true; continue; }
      slot.knobs.forEach((v, k) => { this.knobs[P.SETMAP[slot.effect]! * 4 + k] = v; });
      this.seqPads |= 1 << slot.effect;
    }
  }

  private knob(set: number, k: number): number { return this.knobs[set * 4 + k]!; }

  /** The LFO triangle of an effect whose K1 is `rate`, `ms` into its life. */
  private triangle(rate: number, ms: number, frame: number): number {
    const r = P.lfoRate(rate);
    if ("free" in r) return P.mfxTriangle(ms, r.free);
    const beat = Math.floor(60000 / this.bpm), d = P.LFO_DIVISIONS[r.division]!;
    const period = Math.floor((beat * d) / 24);
    if (this.origin === null) return P.mfxTriangle(ms, period);
    // Synced: the cycle starts on the transport's first beat.
    const ticks = ((frame - this.origin) / this.sr) * (this.bpm / 60) * 24;
    return P.mfxTriangle(((((ticks % d) + d) % d) / d) * period, period);
  }

  /** The ARM's service tick: which effects run, and their parameters. */
  private tick(frame: number): void {
    const msOf = (since: number): number => ((frame - since) / this.sr) * 1000;
    const pads = activePads(this.state) | this.seqPads;
    let sets = 0;
    for (let p = 0; p < 6; p++) if (pads & (1 << p)) sets |= 1 << P.SETMAP[p]!;
    for (let s = 0; s < 5; s++) if (sets & (1 << s) && !(this.sets & (1 << s))) this.since[s] = frame;
    this.sets = sets;
    if (this.pads & ~pads) {
      if (!(sets & (1 << P.SET_PHASER))) this.phaser.reset();
      if (!(sets & (1 << P.SET_FILTER))) this.filter.reset();
      if (!(sets & (1 << P.SET_GATER))) this.gater.reset();
    }
    this.pads = pads;

    if (sets & (1 << P.SET_GATER)) {
      const bar = Math.floor(60000 / this.bpm) * 4;
      const period = Math.max(1, Math.floor(bar / P.gaterDivision(this.knob(P.SET_GATER, 0))));
      const phase = Math.floor(msOf(this.since[P.SET_GATER]!)) % period;
      const open = phase * 128 < P.gaterDuty(this.knob(P.SET_GATER, 2)) * period;
      this.gateTarget = open ? 1 - 2 ** -23 : P.gaterFloor(this.knob(P.SET_GATER, 1));
      this.gateK = P.gaterSmooth(this.knob(P.SET_GATER, 3));
    }
    if (sets & (1 << P.SET_FILTER)) {
      const tri = 127 - this.triangle(this.knob(P.SET_FILTER, 0), msOf(this.since[P.SET_FILTER]!), frame);
      this.freq = P.filterFreq(P.lfoSweep(tri, this.knob(P.SET_FILTER, 3), this.knob(P.SET_FILTER, 1)));
      this.q = P.filterQ(this.knob(P.SET_FILTER, 2));
    }
    if (sets & (1 << P.SET_PHASER)) {
      const tri = this.triangle(this.knob(P.SET_PHASER, 0), msOf(this.since[P.SET_PHASER]!), frame);
      this.phaserA = P.phaserCoeff(P.lfoSweep(tri, 64, this.knob(P.SET_PHASER, 1)));
    }
    if (sets & (1 << P.SET_DIGITISE)) {
      const x = P.digitiseEnvelope(this.knob(P.SET_DIGITISE, 3), msOf(this.since[P.SET_DIGITISE]!));
      const amount = (v: number): number => (x === null ? v : (v * x) >> 7);
      this.hold = P.digitiseHold(amount(this.knob(P.SET_DIGITISE, 0)));
      this.shift = P.digitiseShift(amount(this.knob(P.SET_DIGITISE, 1)));
    }
    this.driveGlitch(frame, !!(pads & (1 << P.PAD_GLITCH)));
  }

  /** The mechanical gesture takes the Glitch engine while it runs (build_sc17.py:1184-1268 c_mechtick). */
  private driveGlitch(frame: number, glitchPad: boolean): void {
    const want = gestureOn(this.state) || this.seqGesture;
    const g = this.gesture;
    if (want && g.phase !== 1) this.gesture = { phase: 1, from: frame };
    else if (!want && g.phase === 1) this.gesture = { phase: 2, from: frame };
    const { phase, from } = this.gesture;
    if (phase !== 0) {
      const knobs = this.gestureKnobs;
      const time = P.gestureTimeMs(knobs[phase === 1 ? 2 : 3]!);
      let x = Math.min(127, Math.floor((Math.min(0x7fff, Math.floor(((frame - from) / this.sr) * 1000)) * 127) / time));
      if (phase === 2 && x >= 127) this.gesture = { phase: 0, from: 0 };
      else {
        if (phase === 2) x = 127 - x;
        const v = P.gestureValues(x, knobs);
        this.glitch.set(v.speed, v.repeat, 0, 0);
        this.glitching = true;
        return;
      }
    }
    this.glitch.set(this.knob(P.SET_GLITCH, 0), this.knob(P.SET_GLITCH, 1), this.knob(P.SET_GLITCH, 2), this.knob(P.SET_GLITCH, 3));
    this.glitching = glitchPad;
  }

  /** `n` frames from absolute frame `start`; an input may be missing (silence). */
  process(inL: Float32Array | undefined, inR: Float32Array | undefined, outL: Float32Array, outR: Float32Array, start: number, n: number): void {
    const f = this.frame;
    for (let i = 0; i < n; i++) {
      const now = start + i;
      let stepped = false;
      while (this.queue.length && this.queue[0]!.frame <= now) {
        const e = this.queue.shift()!;
        // A random step draws once, from the tick it starts on.
        this.seq[e.track] = (e.value & 7) !== 7 ? e.value & 7 : 1 + fxSeqRandom(this.state.slots,
          this.origin === null ? 0 : Math.round(((e.frame - this.origin) / this.sr) * (this.bpm / 60) * 24));
        stepped = true;
      }
      if (stepped || this.block <= 0) { this.sequencer(); this.tick(now); this.block = BLOCK; }
      this.block--;
      f[0] = inL ? inL[i]! : 0;
      f[1] = inR ? inR[i]! : f[0];
      if (!this.enabled) { outL[i] = f[0]; outR[i] = f[1]; continue; }
      this.glitch.process(f, this.glitching);
      const pads = this.pads;
      if (pads & (1 << P.PAD_DIGITISE)) this.digitise.process(f, this.hold, this.shift);
      if (pads & (1 << P.PAD_PHASER)) this.phaser.process(f, this.phaserA, P.phaserFeedback(this.knob(P.SET_PHASER, 2)), P.phaserMix(this.knob(P.SET_PHASER, 3)));
      // Both filter pads at once: the high pass (build_sc17.py:585).
      if (pads & ((1 << P.PAD_LOWPASS) | (1 << P.PAD_HIGHPASS))) this.filter.process(f, this.freq, this.q, !!(pads & (1 << P.PAD_HIGHPASS)));
      if (pads & (1 << P.PAD_GATER)) this.gater.process(f, this.gateTarget, this.gateK);
      if (this.state.compressor.on) this.compressor.process(f);
      outL[i] = f[0];
      outR[i] = f[1];
    }
  }
}
