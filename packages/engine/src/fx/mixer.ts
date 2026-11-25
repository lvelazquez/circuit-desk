// The project mixer: per track the drum knobs (drums), the sidechain (Synth 1/2, MIDI 1/2), level and
// pan, then the reverb and delay sends and returns. Automation lanes move level, pan, sends and the
// drums' distortion and EQ at exact frames. Pure DSP; the mixer worklet runs it.
// Track order everywhere: Synth 1, Synth 2, MIDI 1, MIDI 2, Drum 1–4 (the engine's strips).
import type { SoundSettings } from "@circuit-desk/ncs";
import type { MixerTarget } from "../nova/protocol.ts";
import * as C from "./curves.ts";
import { HacksDrumChain, needsDrumChain, type LfoClock } from "./hacksdrum.ts";
import { Reverb, SidechainEnv, StereoDelay, TiltEq, drumShape } from "./effects.ts";

/** Each strip's index in the project's send lists (ncs SEND_TRACKS: Synth 1, Synth 2, Drum 1–4, MIDI 1, MIDI 2). */
const SEND_INDEX = [0, 1, 6, 7, 2, 3, 4, 5];

/** Level and pan changes glide over this long, so a stepped lane does not click (the firmware smooths its gains too). */
const GLIDE_SECONDS = 0.005;

interface Strip {
  level: number; pan: number;
  /** Current gains, gliding toward the targets tgl / tgr. */
  gl: number; gr: number; tgl: number; tgr: number;
  rev: number; del: number; tilt: number; drive: number;
  eq: [TiltEq, TiltEq];
  /** The EQ knob 0–127 (CIRCUIT-HACKS' filter modes read it as their frequency). */
  eqKnob: number;
  /** CIRCUIT-HACKS' drum chain, or null: the stock drum path. */
  mod: HacksDrumChain | null;
}

export type MixerEvent =
  | { frame: number; drum: number }
  /** A pattern note of note track `note` (0–3), for CIRCUIT-HACKS' side-chain sources. */
  | { frame: number; note: number }
  | { frame: number; track: number; target: MixerTarget; value: number };

export class ProjectMixer {
  readonly sr: number;
  private strips: Strip[];
  private readonly sidechains: SidechainEnv[];
  /** Which drum (0–3) triggers each sidechain (Synth 1, Synth 2, MIDI 1, MIDI 2); -1 = none. */
  private scSource = [-1, -1, -1, -1];
  /** CIRCUIT-HACKS: which note track (0–3) triggers each sidechain instead; -1 = none. */
  private scNoteSource = [-1, -1, -1, -1];
  private readonly lfoClock: LfoClock = { bpm: 120, origin: 0 };
  private readonly delay: StereoDelay;
  private readonly reverb: Reverb;
  private fxBypass = false;
  private queue: MixerEvent[] = [];
  /** CIRCUIT-HACKS' delay throw: every strip's delay send while Digitise is held, or null. */
  private throwGain: number | null = null;
  /** False passes every strip straight through at unity (the app's FX switch). */
  enabled = true;
  private haveSettings = false;
  private readonly ret: [number, number] = [0, 0];
  private readonly glide: number;

  constructor(sr: number) {
    this.sr = sr;
    this.glide = 1 - Math.exp(-1 / (GLIDE_SECONDS * sr));
    this.strips = Array.from({ length: 8 }, () => ({
      level: 127, pan: 64, gl: 1, gr: 1, tgl: 1, tgr: 1, rev: 0, del: 0, tilt: 0, drive: 0, eq: [new TiltEq(sr), new TiltEq(sr)] as [TiltEq, TiltEq], eqKnob: 64, mod: null,
    }));
    this.sidechains = [0, 1, 2, 3].map(() => new SidechainEnv(sr));
    this.delay = new StereoDelay(sr);
    this.reverb = new Reverb(sr);
  }

  /** The project's stored settings; every strip jumps to them (no glide). */
  set(s: SoundSettings, bpm: number): void {
    this.strips = this.strips.map((old, t) => {
      const drum = t >= 4 ? s.drums[t - 4] : undefined;
      const strip: Strip = {
        ...old,
        level: drum ? drum.level : s.levels[t] ?? 100,
        pan: drum ? drum.pan : s.pans[t] ?? 64,
        rev: C.sendGain(s.reverb.sends[SEND_INDEX[t]!] ?? 0), del: C.sendGain(s.delay.sends[SEND_INDEX[t]!] ?? 0),
        tilt: drum ? C.drumTilt(drum.eq) : 0, drive: drum ? C.drumDrive(drum.distortion) : 0,
        eqKnob: drum ? drum.eq : 64,
      };
      const fx = drum ? s.hacks?.drums[t - 4] ?? null : null;
      // The same values keep the chain, so an edit while playing does not cut its envelopes.
      strip.mod = !fx || !needsDrumChain(fx) ? null
        : old.mod && JSON.stringify(old.mod.fx) === JSON.stringify(fx) ? old.mod : new HacksDrumChain(this.sr, fx, this.lfoClock);
      this.aim(strip);
      strip.gl = strip.tgl; strip.gr = strip.tgr;
      return strip;
    });
    this.lfoClock.bpm = bpm;
    s.sidechains.forEach((sc, i) => {
      this.sidechains[i]!.set(sc.attack, sc.hold, sc.decay, sc.depth);
      const note = sc.depth > 0 ? s.hacks?.sidechainSources[i] ?? null : null;
      this.scNoteSource[i] = note ?? -1;
      this.scSource[i] = note === null && sc.source <= 3 && sc.depth > 0 ? sc.source : -1;
    });
    this.delay.set(s.delay, bpm);
    this.reverb.set(s.reverb.type, s.reverb.decay, s.reverb.damping);
    this.fxBypass = s.fxBypass;
    this.haveSettings = true;
  }

  /** Drops pending drum triggers and automation (playback stopped). */
  clear(): void {
    this.queue = [];
    for (const s of this.strips) s.mod?.reset();
  }

  /** Every strip's delay send at `value` (0–127) until null: the strips' own sends come back. */
  setThrow(value: number | null): void { this.throwGain = value === null ? null : C.sendGain(value); }

  /** The audio time (s) the transport started at (CIRCUIT-HACKS' synced drum LFOs). */
  setOrigin(time: number): void { this.lfoClock.origin = time; }

  /** A pattern note of note track `track` (0–3) at absolute frame `frame`. */
  noteTrigger(frame: number, track: number): void { this.enqueue({ frame, note: track }); }

  /** A drum hit at absolute frame `frame` (for the sidechains). */
  trigger(frame: number, drum: number): void { this.enqueue({ frame, drum }); }

  /** An automation change of strip `track` at absolute frame `frame`. */
  automate(frame: number, track: number, target: MixerTarget, value: number): void { this.enqueue({ frame, track, target, value }); }

  private enqueue(e: MixerEvent): void {
    let i = this.queue.length;
    while (i > 0 && this.queue[i - 1]!.frame > e.frame) i--;
    this.queue.splice(i, 0, e);
  }

  private aim(s: Strip): void {
    const [pl, pr] = C.panGains(s.pan), g = C.levelGain(s.level);
    s.tgl = g * pl; s.tgr = g * pr;
  }

  private apply(e: MixerEvent): void {
    if ("drum" in e) {
      this.scSource.forEach((src, k) => { if (src === e.drum) this.sidechains[k]!.trigger(); });
      this.strips[4 + e.drum]?.mod?.trigger(e.frame / this.sr);
      return;
    }
    if ("note" in e) { this.scNoteSource.forEach((src, k) => { if (src === e.note) this.sidechains[k]!.trigger(); }); return; }
    const s = this.strips[e.track];
    if (!s) return;
    switch (e.target) {
      case "level": s.level = e.value; this.aim(s); break;
      case "pan": s.pan = e.value; this.aim(s); break;
      case "reverb": s.rev = C.sendGain(e.value); break;
      case "delay": s.del = C.sendGain(e.value); break;
      case "drumDistortion": if (e.track >= 4) s.drive = C.drumDrive(e.value); break;
      case "drumEq": if (e.track >= 4) { s.tilt = C.drumTilt(e.value); s.eqKnob = e.value; } break;
    }
  }

  /**
   * Mixes `n` frames starting at absolute frame `start`. `inputs[t]` is the strip's [left, right]
   * (either may be missing: silence). Writes the stereo result to `outL`, `outR`.
   */
  process(inputs: readonly (readonly (Float32Array | undefined)[] | undefined)[], outL: Float32Array, outR: Float32Array, start: number, n: number): void {
    const bypass = !this.enabled || !this.haveSettings;
    for (let i = 0; i < n; i++) {
      while (this.queue.length && this.queue[0]!.frame <= start + i) this.apply(this.queue.shift()!);
      const duck = this.sidechains.map((s) => s.next());
      let l = 0, r = 0;
      let revL = 0, revR = 0, delL = 0, delR = 0;
      for (let t = 0; t < 8; t++) {
        const s = this.strips[t]!;
        s.gl += (s.tgl - s.gl) * this.glide;
        s.gr += (s.tgr - s.gr) * this.glide;
        const inp = inputs[t];
        const a = inp?.[0], b = inp?.[1] ?? a;
        if (!a) continue;
        let xl = a[i]!, xr = b![i]!;
        if (bypass) { l += xl; r += xr; continue; }
        if (t >= 4) {
          // CIRCUIT-HACKS' filter modes use the EQ knob as their frequency and keep the stock tilt flat.
          const tilt = s.mod && s.mod.fx.filter !== "tilt" ? 0 : s.tilt;
          if (tilt !== 0) { xl = s.eq[0].process(xl, tilt); xr = s.eq[1].process(xr, tilt); }
          if (s.drive > 0) { xl = drumShape(xl, s.drive); xr = drumShape(xr, s.drive); }
          // The drum voice is mono (pack samples are), so one chain serves both sides.
          if (s.mod) xl = xr = s.mod.process(xl, (start + i) / this.sr, s.drive, s.eqKnob);
        }
        const d = t < 4 ? duck[t]! : 1;
        const yl = xl * s.gl * d, yr = xr * s.gr * d;
        l += yl; r += yr;
        revL += yl * s.rev; revR += yr * s.rev;
        const send = this.throwGain ?? s.del;
        delL += yl * send; delR += yr * send;
      }
      if (!bypass && !this.fxBypass) {
        this.ret[0] = 0; this.ret[1] = 0;
        this.delay.process(delL, delR, this.ret);
        this.reverb.process(revL, revR, this.ret);
        l += this.ret[0]; r += this.ret[1];
      }
      outL[i] = l; outR[i] = r;
    }
  }
}
