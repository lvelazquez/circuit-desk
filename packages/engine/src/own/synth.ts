// One MIDI track of the CIRCUIT-HACKS own synth: voice modes, envelope, LFO, matrix, filter, effect
// and VCA around the sources of its engine.
//
// Behaviour from circuit-hacks-rc (MIT, (c) 2026 Ghillermo): docs/VOICES.md "Voice modes",
// "Modulation"; tools/poly.py, vmode.py, vcf21.py (note handling) and vcf21_dsp.py (envelope, VCA,
// chain). A re-implementation from the documented behaviour, not the DSP code.
//
// Not modelled: the voice limiter (VOICES.md "Voice limit"), FM voices shared between the two
// tracks, and the global velocity controls of the Setup view.
import { parseFm8Record, parseOwnPatch } from "@circuit-desk/patch";
import type { Fm8Record, OwnPatch } from "@circuit-desk/patch";
import { TrackFilter, filterSetting } from "./filter.ts";
import type { FilterSetting } from "./filter.ts";
import { Effect } from "./fx.ts";
import { Lfo, Matrix, codeRange } from "./lfo.ts";
import type { OscFrame } from "./osc.ts";
import {
  BLOCK, ENV_FLOOR, OFF_FADE, SEND_UNIT, SOURCE_LEVEL, STEAL_FADE, VOICE_DEFAULT, attackSeconds, chordLevel, clamp, decayTau,
  detuneSemitones, glideTau, lcgNext, lcgValue, releaseTau, vcaGain,
} from "./params.ts";
import type { OwnSynthApi, OwnSynthSetup, Source, SourceRegistry, SourceSpec } from "./types.ts";
import { drumDecayTau, drumEnvStart } from "./vadrum.ts";

/** Codes as indexes (code - 1). */
const FILT = 0, RES = 1, ENVF = 2, LFOF = 3, ATK = 4, DEC = 5, SUS = 6, REL = 7, FXAMT = 8, GAIN = 9, LRATE = 10,
  LFOV = 11, FXTYPE = 12, ENVA = 14, FTYPE = 15;

const RETRIG = 0, LEGATO = 1, GLIDE = 2, POLY = 3, UNI_RETRIG = 4, UNI_LEGATO = 5, UNI_GLIDE = 6, UNI_ALWAYS = 7;

type Stage = "idle" | "attack" | "decay" | "release";

/** The device's envelope: linear attack, exponential glide to the sustain, exponential release (vcf21_dsp.py:896-922). */
class Adsr {
  value = 0;
  stage: Stage = "idle";

  /** A trigger starts again from nothing; with no attack it starts at the top (vcf21_dsp.py:873-879). */
  trigger(atk: number): void {
    const instant = attackSeconds(atk) === 0;
    this.value = instant ? 1 : 0;
    this.stage = instant ? "decay" : "attack";
  }

  release(): void {
    if (this.stage !== "idle") this.stage = "release";
  }

  reset(): void {
    this.value = 0;
    this.stage = "idle";
  }

  advance(n: number, sampleRate: number, atk: number, dec: number, sus: number, rel: number): void {
    const dt = n / sampleRate;
    if (this.stage === "attack") {
      this.value += dt / Math.max(1e-6, attackSeconds(atk));
      if (this.value >= 1) { this.value = 1; this.stage = "decay"; }
    } else if (this.stage === "decay") {
      const target = sus / 128;
      this.value = target + (this.value - target) * Math.exp(-dt / decayTau(dec));
    } else if (this.stage === "release") {
      this.value *= Math.exp(-dt / releaseTau(rel));
      if (this.value < ENV_FLOOR) this.reset();
    }
  }
}

class Voice {
  readonly source: Source;
  readonly frame: OscFrame;
  readonly env = new Adsr();
  active = false;
  /** The key is down and this voice plays it. */
  held = false;
  note = 60;
  velocity = 100;
  unison = 0;
  /** Base pitch and its target (a glide in progress), and the paraphonic second oscillator's. */
  pitch = 60;
  target = 60;
  target2 = 60;
  offset = 0;
  /** Start order, to find the oldest. */
  age = 0;
  freedAt = 0;
  gain = 0;
  /** Samples left of a fade to nothing; 0 = not fading. */
  fade = 0;
  /** A note waiting for the fade of a stolen voice. */
  pending = false;
  pendingNote = 60;
  pendingVelocity = 100;
  pendingSample: number | undefined;

  constructor(source: Source, codes: Float64Array) {
    this.source = source;
    this.frame = { pitch: 60, pitch2: 60, codes, env: 0, lfo: 0, gate: false };
  }

  free(order: number): void {
    this.active = this.held = this.pending = false;
    this.fade = 0;
    this.gain = 0;
    this.freedAt = order;
    this.env.reset();
    this.source.reset();
  }
}

interface Held { note: number; velocity: number; sample: number | undefined }

type Event =
  | { frame: number; type: "on"; note: number; velocity: number; sample: number | undefined }
  | { frame: number; type: "off"; note: number }
  | { frame: number; type: "code"; code: number; value: number }
  | { frame: number; type: "drum"; drum: number }
  | { frame: number; type: "silence" };

/** Everything that depends on the patch; null while the track makes no sound. */
interface Track {
  patch: OwnPatch;
  fm8: Fm8Record | null;
  spec: SourceSpec;
  bpm: number;
  mode: number;
  glideTau: number;
  voices: Voice[];
  matrix: Matrix;
  /** One envelope and one filter for the track; the VA-drum's voices each have their own envelope. */
  drum: boolean;
  /** FM and VA-drum: a released voice sounds on by itself. */
  perVoice: boolean;
  stereo: boolean;
  /** Two notes held in a mono mode go to the two oscillators. */
  paraphonic: boolean;
  sourceLevel: number;
  lo: Float64Array;
  hi: Float64Array;
}

export class OwnSynth implements OwnSynthApi {
  private readonly sampleRate: number;
  private readonly registry: SourceRegistry;
  private track: Track | null = null;
  private readonly events: Event[] = [];
  private readonly held: Held[] = [];
  private readonly base = new Float64Array(34);
  private readonly codes = new Float64Array(34);
  private readonly env = new Adsr();
  private readonly lfo = new Lfo();
  private readonly filters = [new TrackFilter(), new TrackFilter()];
  private readonly effects: Effect[];
  private readonly filterState: FilterSetting = { mode: "off", index: 63 };
  private readonly mixL = new Float32Array(BLOCK);
  private readonly mixR = new Float32Array(BLOCK);
  private readonly scratchL = new Float32Array(BLOCK);
  private readonly scratchR = new Float32Array(BLOCK);
  private lfoValue = 0;
  private filterEnv = 0;
  private vca = 0;
  private order = 0;
  /** The VCA's velocity in the mono modes. */
  private velocity = 100;
  /** The last note any voice slid to, for "uni always-glide". */
  private lastPitch: number | null = null;
  private n1 = 60;
  private n2 = 60;
  private n2Older = false;
  private randomState = 0x31415;

  constructor(sampleRate: number, registry: SourceRegistry) {
    this.sampleRate = sampleRate;
    this.registry = registry;
    this.effects = [new Effect(sampleRate), new Effect(sampleRate)];
  }

  setup(s: OwnSynthSetup): void {
    this.track = null;
    this.held.length = 0;
    this.events.length = 0;
    this.env.reset();
    this.lfo.reset();
    for (const f of this.filters) f.reset();
    for (const e of this.effects) e.reset();
    this.lfoValue = this.filterEnv = this.vca = 0;
    this.lastPitch = null;
    this.n1 = this.n2 = 60;
    this.n2Older = false;

    const patch = parseOwnPatch(s.pad);
    // The device refuses a record whose sum is wrong (patchtool.py:63-65).
    if (!patch || patch.state !== "ok") return;
    const spec = this.registry[patch.engine];
    if (!spec) return;
    const fm8 = s.fm8 ? parseFm8Record(s.fm8) : null;
    const ctx = { sampleRate: this.sampleRate, bpm: s.bpm, patch, fm8, assets: s.assets ?? {} };
    const v = patch.voice.state === "ok" ? patch.voice : VOICE_DEFAULT;
    const count = spec.monoOnly ? 1 : Math.max(1, spec.polyVoices, spec.unisonVoices);
    const voices = Array.from({ length: count }, () => new Voice(spec.create(ctx), this.codes));
    const mode = v.mode;
    const lo = new Float64Array(34), hi = new Float64Array(34);
    for (let c = 1; c <= 34; c++) [lo[c - 1], hi[c - 1]] = codeRange(c, patch.engine);
    const e = patch.engine;
    this.base.set(patch.codes);
    this.codes.set(patch.codes);
    this.track = {
      patch, fm8, spec, bpm: s.bpm, mode,
      glideTau: spec.glides ? glideTau(v.glide) : 0,
      voices,
      matrix: new Matrix(patch),
      drum: e === "va-drum",
      perVoice: e === "va-drum" || e === "fm",
      stereo: voices[0]!.source.renderStereo !== undefined,
      paraphonic: patch.flags.dual && mode <= GLIDE && (e === "osc" || e === "va-drum" || e === "wavetable"),
      // Sample and granular sources write device-scale levels; the others write -1..1 for the
      // device's half scale (osc, VA-drum, wavetable, FM).
      sourceLevel: e === "sample" || e === "granular" ? 1 : SOURCE_LEVEL,
      lo, hi,
    };
    const detune = detuneSemitones(v.detune);
    const stack = Math.min(count, spec.unisonVoices);
    voices.forEach((voice, i) => {
      voice.unison = i;
      voice.offset = mode >= UNI_RETRIG && stack > 1 && i < stack ? -detune + (2 * detune * i) / (stack - 1) : 0;
    });
  }

  // ── Events ─────────────────────────────────────────────────────────────────────────────────

  private push(e: Event): void {
    let i = this.events.length;
    while (i > 0 && this.events[i - 1]!.frame > e.frame) i--;
    this.events.splice(i, 0, e);
  }

  noteOn(frame: number, note: number, velocity: number, sample?: number): void {
    if (velocity <= 0) this.noteOff(frame, note);
    else this.push({ frame, type: "on", note, velocity, sample });
  }

  noteOff(frame: number, note: number): void { this.push({ frame, type: "off", note }); }

  setCode(frame: number, code: number, value: number): void { this.push({ frame, type: "code", code, value }); }

  drumHit(frame: number, drum: number): void { this.push({ frame, type: "drum", drum }); }

  silence(frame: number): void { this.push({ frame, type: "silence" }); }

  private apply(e: Event, frame: number): void {
    const t = this.track;
    if (!t) return;
    if (e.type === "on") this.keyDown(t, frame, e.note, e.velocity, e.sample);
    else if (e.type === "off") this.keyUp(t, e.note);
    else if (e.type === "code") {
      if (e.code >= 1 && e.code <= 34) this.base[e.code - 1] = clamp(e.value, t.lo[e.code - 1]!, t.hi[e.code - 1]!);
    } else if (e.type === "drum") t.matrix.drumHit(frame, e.drum);
    else {
      this.held.length = 0;
      this.env.release();
      for (const v of t.voices) {
        if (v.active) this.turnOff(v, STEAL_FADE);
      }
    }
  }

  // ── Voice modes ────────────────────────────────────────────────────────────────────────────

  private turnOff(v: Voice, seconds: number): void {
    v.held = false;
    v.pending = false;
    if (v.fade === 0) v.fade = Math.max(1, Math.round(seconds * this.sampleRate));
  }

  /** Gives a voice a note, and tells its source. */
  private startVoice(t: Track, v: Voice, note: number, velocity: number, sample: number | undefined, retrigger: boolean, from: number | null): void {
    const fresh = !v.active;
    v.active = v.held = true;
    v.fade = 0;
    v.pending = false;
    v.note = note;
    v.velocity = velocity;
    v.target = v.target2 = note;
    v.pitch = from ?? note;
    if (retrigger || fresh) v.age = ++this.order;
    if (t.drum && (retrigger || fresh)) v.env.trigger(this.base[ATK]!);
    v.source.start({ note, velocity, retrigger: retrigger || fresh, unison: v.unison, ...(sample === undefined ? {} : { sample }) });
  }

  /** Moves a sounding voice to another note: a slide, or a jump. */
  private retarget(t: Track, v: Voice, note: number, velocity: number, sample: number | undefined, retrigger: boolean, slide: boolean): void {
    const from = slide && t.glideTau > 0 ? v.pitch : null;
    this.startVoice(t, v, note, velocity, sample, retrigger, from);
  }

  private triggerTrack(t: Track, velocity: number): void {
    this.env.trigger(this.base[ATK]!);
    if (t.drum) this.filterEnv = drumEnvStart(t.patch.flags.engineBits, velocity);
  }

  private keyDown(t: Track, frame: number, note: number, velocity: number, sample: number | undefined): void {
    const at = this.held.findIndex((h) => h.note === note);
    if (at >= 0) this.held.splice(at, 1);
    const alone = this.held.length === 0;
    this.held.push({ note, velocity, sample });
    t.matrix.noteOn(frame, note, velocity);

    let mode = t.mode;
    // One voice only (granular): every mode is its one-voice equivalent.
    if (t.spec.monoOnly) mode = mode === POLY || mode === UNI_RETRIG ? RETRIG : mode === UNI_LEGATO ? LEGATO : mode >= UNI_GLIDE ? GLIDE : mode;

    if (mode === POLY) {
      this.polyNote(t, alone, note, velocity, sample);
      return;
    }

    const unison = mode >= UNI_RETRIG;
    const retrigger = alone || mode === RETRIG || mode === UNI_RETRIG;
    const slide = alone ? mode === UNI_ALWAYS : mode === GLIDE || mode === UNI_GLIDE || mode === UNI_ALWAYS;
    if (retrigger || !unison) this.velocity = velocity;
    if (retrigger) this.triggerTrack(t, velocity);

    if (!unison) {
      const v = t.voices[0]!;
      if (t.paraphonic) this.assignParaphonic(note, alone);
      const from = slide && v.active && t.glideTau > 0 ? v.pitch : null;
      this.startVoice(t, v, note, velocity, sample, retrigger, from);
      if (t.paraphonic) this.setParaphonic(v, from === null);
      this.lastPitch = v.target;
      return;
    }
    const count = Math.min(t.voices.length, t.spec.unisonVoices);
    for (let i = 0; i < count; i++) {
      const v = t.voices[i]!;
      // "Always-glide" slides even from silence, from the previous note.
      const from = slide && t.glideTau > 0 ? (v.active && !alone ? v.pitch : mode === UNI_ALWAYS ? this.lastPitch : null) : null;
      this.startVoice(t, v, note, velocity, sample, retrigger, from);
    }
    this.lastPitch = note;
  }

  private polyNote(t: Track, alone: boolean, note: number, velocity: number, sample: number | undefined): void {
    // With a shared envelope the last released note rings alone: a new phrase cuts it (poly.py:18).
    if (alone && !t.perVoice) {
      for (const v of t.voices) if (v.active) this.turnOff(v, OFF_FADE);
    }
    this.velocity = velocity;
    this.triggerTrack(t, velocity);
    const count = Math.min(t.voices.length, Math.max(1, t.spec.polyVoices));
    let free: Voice | null = null, fading: Voice | null = null, oldest: Voice | null = null;
    for (let i = 0; i < count; i++) {
      const v = t.voices[i]!;
      if (!v.active) { if (!free || v.freedAt < free.freedAt) free = v; }
      else if (v.fade > 0 && !v.pending) fading ??= v;
      else if (!oldest || v.age < oldest.age) oldest = v;
    }
    if (free) {
      this.startVoice(t, free, note, velocity, sample, true, null);
      return;
    }
    // Taken from a sounding voice: it fades 2 ms, then starts the new note.
    const v = fading ?? oldest!;
    v.fade = 0;
    this.turnOff(v, STEAL_FADE);
    v.pending = v.held = true;
    v.age = ++this.order;
    v.note = v.pendingNote = note;
    v.pendingVelocity = velocity;
    v.pendingSample = sample;
  }

  private keyUp(t: Track, note: number): void {
    const at = this.held.findIndex((h) => h.note === note);
    if (at < 0) return;
    const wasTop = at === this.held.length - 1;
    this.held.splice(at, 1);
    const none = this.held.length === 0;
    const mode = t.spec.monoOnly && t.mode >= POLY ? (t.mode === UNI_LEGATO ? LEGATO : t.mode >= UNI_GLIDE ? GLIDE : RETRIG) : t.mode;

    if (mode === POLY) {
      for (const v of t.voices) {
        if (!v.active || !v.held || v.note !== note) continue;
        v.held = false;
        if (v.pending) continue;
        if (t.perVoice || none) v.source.release();
        else this.turnOff(v, OFF_FADE);
      }
      if (none) this.env.release();
      return;
    }
    if (none) {
      this.env.release();
      for (const v of t.voices) {
        if (!v.active) continue;
        v.held = false;
        v.source.release();
      }
      return;
    }
    // A unison stays where it is until every key is up.
    if (mode >= UNI_RETRIG) return;
    const v = t.voices[0]!;
    const back = this.held[this.held.length - 1]!;
    if (t.paraphonic) {
      if (note !== this.n1 && note !== this.n2) return;
      const other = note === this.n1 ? this.n2 : this.n1;
      // The freed oscillator takes a waiting key, else joins the other one.
      const waiting = [...this.held].reverse().find((h) => h.note !== other)?.note ?? other;
      if (note === this.n1) this.n1 = waiting;
      if (note === this.n2) this.n2 = waiting;
      this.setParaphonic(v, mode !== GLIDE || t.glideTau === 0);
      return;
    }
    // A voice that has died (a sample, a drum) is not brought back by letting a key go.
    if (wasTop && v.active) this.retarget(t, v, back.note, back.velocity, back.sample, false, mode === GLIDE);
  }

  /** The first key takes both oscillators, the next ones replace the older one (vcf21.py:3974-3975; the order is an estimate). */
  private assignParaphonic(note: number, alone: boolean): void {
    if (alone) {
      this.n1 = this.n2 = note;
      this.n2Older = false;
    } else if (this.n1 === this.n2) {
      this.n2 = note;
      this.n2Older = false;
    } else {
      if (this.n2Older) this.n2 = note;
      else this.n1 = note;
      this.n2Older = !this.n2Older;
    }
  }

  private setParaphonic(v: Voice, jump: boolean): void {
    v.note = v.target = this.n1;
    v.target2 = this.n2;
    if (jump) v.pitch = this.n1;
  }

  // ── Render ─────────────────────────────────────────────────────────────────────────────────

  process(left: Float32Array, right: Float32Array, startFrame: number): void {
    const length = left.length;
    let at = 0, used = 0;
    while (at < length) {
      const frame = startFrame + at;
      while (used < this.events.length && this.events[used]!.frame <= frame) this.apply(this.events[used++]!, frame);
      let n = Math.min(BLOCK, length - at);
      const next = this.events[used];
      if (next) n = Math.min(n, next.frame - frame);
      if (this.track) this.render(this.track, left, right, at, n, frame);
      else {
        left.fill(0, at, at + n);
        right.fill(0, at, at + n);
      }
      at += n;
    }
    if (used > 0) {
      this.events.copyWithin(0, used);
      this.events.length -= used;
    }
  }

  private render(t: Track, left: Float32Array, right: Float32Array, at: number, n: number, frame: number): void {
    const sr = this.sampleRate, c = this.codes;
    t.matrix.update(frame, n, t.bpm, sr);
    c.set(this.base);
    if (t.matrix.active) {
      t.matrix.apply(c);
      for (let i = 0; i < 34; i++) c[i] = clamp(c[i]!, t.lo[i]!, t.hi[i]!);
    }

    this.env.advance(n, sr, c[ATK]!, c[DEC]!, c[SUS]!, c[REL]!);
    if (t.drum) {
      // The LFO knob is the noise level, so the LFO itself is a new random value each block (vcf21_dsp.py:962).
      this.randomState = lcgNext(this.randomState);
      this.lfoValue = lcgValue(this.randomState);
    } else {
      this.lfoValue = this.lfo.next(frame, n, c[LRATE]!, t.patch.lfoShape ?? 0, t.bpm, sr);
    }
    const env = this.env.value, lfo = this.lfoValue;

    // Voices.
    this.mixL.fill(0, 0, n);
    if (t.stereo) this.mixR.fill(0, 0, n);
    let sounding = 0;
    for (const v of t.voices) if (v.active && (v.fade === 0 || v.pending)) sounding++;
    const chord = chordLevel(sounding);
    // Sources apply no velocity of their own except FM's operator sensitivity, which the device has on
    // top of this one. Poly and unison put it on each voice and the VCA's at full (poly.py:15-16,
    // :146-150); the mono modes put it on the VCA's envelope share.
    const records = t.mode >= POLY && !t.spec.monoOnly;
    const slideKeep = t.glideTau > 0 ? Math.exp(-n / (sr * t.glideTau)) : 0;
    let any = false, keyNote = this.n1;

    for (const v of t.voices) {
      if (!v.active) continue;
      v.pitch = v.target + (v.pitch - v.target) * slideKeep;
      if (t.drum) {
        v.env.advance(n, sr, c[ATK]!, c[DEC]!, 0, c[REL]!);
        // One-shot: the decay goes down to nothing.
        if (v.env.stage === "decay" && v.env.value < ENV_FLOOR) v.env.reset();
      }
      const f = v.frame;
      f.pitch = v.pitch + v.offset;
      f.pitch2 = t.paraphonic ? v.target2 + (v.pitch - v.target) + v.offset : f.pitch;
      f.env = t.drum ? v.env.value : env;
      f.lfo = lfo;
      f.gate = v.held;
      keyNote = t.paraphonic ? (v.pitch + f.pitch2) / 2 : v.target;

      const from = v.gain;
      let to = t.sourceLevel * (records ? (v.velocity / 128) * chord : 1);
      if (v.fade > 0) {
        to = v.fade <= n ? 0 : from * (1 - n / v.fade);
        v.fade = Math.max(0, v.fade - n);
      }
      // A voice starting from nothing ramps over its first block.
      const step = (to - from) / n;
      this.scratchL.fill(0, 0, n);
      if (t.stereo) {
        this.scratchR.fill(0, 0, n);
        v.source.renderStereo!(this.scratchL, this.scratchR, 0, n, f);
        for (let i = 0; i < n; i++) this.mixR[i]! += this.scratchR[i]! * (from + step * (i + 1));
      } else {
        v.source.render(this.scratchL, 0, n, f);
      }
      for (let i = 0; i < n; i++) this.mixL[i]! += this.scratchL[i]! * (from + step * (i + 1));
      v.gain = to;
      any = true;
      this.retire(t, v);
    }

    // The track chain.
    if (t.drum) this.filterEnv *= Math.exp(-n / (sr * drumDecayTau(c[REL]!)));
    filterSetting(this.filterState, c[FTYPE]!, c[FILT]!, c[ENVF]!, c[LFOF]!, t.drum ? this.filterEnv : env, lfo, keyNote);
    this.filters[0]!.set(this.filterState, c[RES]!, sr);
    this.filters[1]!.set(this.filterState, c[RES]!, sr);

    // VCA: the GAIN knob plus the envelope's signed share times the velocity (below zero it closes), then the
    // tremolo, whose sign inverts the LFO (vcf21_dsp.py:1042-1071, BISEND).
    const velocity = records ? 127 : this.velocity;
    let target = Math.max(0, vcaGain(c[GAIN]!) + (c[ENVA]! / SEND_UNIT) * (t.spec.ownAmp ? 1 : env) * (velocity / 128));
    const tremolo = c[LFOV]! / SEND_UNIT;
    if (tremolo !== 0) target *= 1 - Math.abs(tremolo) * ((1 - Math.sign(tremolo) * lfo) / 2);
    if (c[ENVA] === 0 && c[LFOV] === 0 && c[GAIN] === 64) target = 1;
    // With nothing to play the gain jumps, so the next note does not ride up from a stale value.
    const start = any ? this.vca : target;
    this.vca = target;

    const route = t.patch.flags.route;
    const channels = t.stereo ? 2 : 1;
    for (let ch = 0; ch < channels; ch++) {
      const buf = ch === 0 ? this.mixL : this.mixR;
      const filter = this.filters[ch]!, effect = this.effects[ch]!;
      if (!route) filter.process(buf, n);
      const step = (target - start) / n, saturate = c[GAIN]! > 64;
      for (let i = 0; i < n; i++) {
        let x = clamp(buf[i]! * (start + step * (i + 1)), -1, 1);
        if (saturate) x = 1.5 * x - 0.5 * x * x * x;
        buf[i] = x;
      }
      effect.process(buf, n, c[FXAMT]!, c[FXTYPE]!);
      if (route) filter.process(buf, n);
    }

    const r = t.stereo ? this.mixR : this.mixL;
    for (let i = 0; i < n; i++) {
      left[at + i] = clamp(this.mixL[i]!, -1, 1);
      right[at + i] = clamp(r[i]!, -1, 1);
    }
  }

  /** Frees a voice that has nothing left to say, or starts the note that waited for its fade. */
  private retire(t: Track, v: Voice): void {
    if (v.fade === 0 && v.gain === 0) {
      if (!v.pending) {
        v.free(++this.order);
        return;
      }
      const note = v.pendingNote, velocity = v.pendingVelocity, sample = v.pendingSample, held = v.held;
      v.free(++this.order);
      this.startVoice(t, v, note, velocity, sample, true, null);
      // Its key went up during the fade: the same rule as any other note-off.
      if (!held) {
        v.held = false;
        if (!t.perVoice && this.held.length > 0) this.turnOff(v, OFF_FADE);
        else v.source.release();
      }
      return;
    }
    if (v.fade > 0) return;
    if (t.drum) {
      if (v.env.stage === "idle" && v.source.finished) v.free(++this.order);
    } else if (t.spec.ownAmp) {
      if (v.source.finished) v.free(++this.order);
    } else if (this.env.stage === "idle" && this.held.length === 0 && vcaGain(this.codes[GAIN]!) === 0) {
      // With VCA GAIN above 0 the device keeps droning after the release, and so does this.
      v.free(++this.order);
    }
  }
}
