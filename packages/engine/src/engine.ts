/// <reference lib="dom" />
// The built-in preview: eight tracks, each an instrument into its own channel strip, then a master
// bus with a limiter. It takes the scheduler's timed messages (performance.now() milliseconds), so
// it plays exactly what would go to a MIDI port. Works on an AudioContext or, for tests and
// rendering, an OfflineAudioContext.
import type { TimedMessage } from "@circuit-desk/playback";
import { Sampler, type FallbackVoice, type SampleLoader } from "./sampler.ts";
import { STAND_IN_PATCHES, Synth } from "./synth.ts";
import type { Instrument } from "./types.ts";
import { NovaInstrument, loadNovaWorklet } from "./nova/instrument.ts";
import { syncNode } from "./nova/sync.ts";
import { MASTER_FX_PROCESSOR, MIXER_PROCESSOR, type MasterFxInit, type MasterFxMessage, type MixerInit, type MixerMessage } from "./nova/protocol.ts";
import type { MasterFxState } from "./masterfx/state.ts";
import type { NovaTableBytes } from "./nova/tables.ts";
import type { SoundSettings } from "@circuit-desk/ncs";
import { OwnInstrument } from "./own/instrument.ts";
import type { OwnSynthSetup } from "./own/types.ts";
import { SOFTCLIP_RANGE, softClipCurve } from "./softclip.ts";

const DRUM_FALLBACK: readonly FallbackVoice[] = ["kick", "snare", "hat", "perc"];
/** Headroom so eight tracks summed rarely reach the limiter. */
const MASTER_LEVEL = 0.6;

export interface TrackStrip { gain: GainNode; instrument: Instrument }

/** A message the engine played: its audio time (s), track (0–7), MIDI bytes and drum sample flip. */
export interface PlayedEvent { time: number; track: number; bytes: number[]; sample?: number }

export class PreviewEngine {
  readonly ctx: BaseAudioContext;
  readonly strips: TrackStrip[];
  private readonly master: GainNode;
  /** Maps the caller's clock (ms) to the audio clock (s). */
  private clock: () => { perfMs: number; audioS: number };
  /** Told about every message played, at its audio time (for sound reports). */
  listener: ((e: PlayedEvent) => void) | null = null;
  /** The project mixer (levels, pans, sidechains, drum knobs, reverb and delay), once useSound ran. */
  private mixer: AudioWorkletNode | null = null;
  private fxOn = true;
  private bpm = 120;
  /** CIRCUIT-HACKS' drum and side-chain settings are playing. */
  private hacks = false;
  /** Shared with the samplers: the tempo, and when the transport started (set by the first note). */
  private readonly lfoClock = { bpm: 120, origin: 0 };
  private started = false;
  private readonly limiter: DynamicsCompressorNode;
  private masterFx: AudioWorkletNode | null = null;
  /** The delay throw last sent to the mixer. */
  private throwSend: number | null = null;
  /** The transport has sent Master FX its start. */
  private fxStarted = false;

  /** `output` is where the mix goes (default: the speakers), e.g. the app's capture tap. */
  constructor(ctx: BaseAudioContext, opts: { drumSamples?: readonly number[]; clock?: () => { perfMs: number; audioS: number }; output?: AudioNode } = {}) {
    this.ctx = ctx;
    this.clock = opts.clock ?? (() => ({ perfMs: performance.now(), audioS: ctx.currentTime }));
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -3; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.1;
    this.master = ctx.createGain();
    this.master.gain.value = MASTER_LEVEL;
    // Limiter, then a soft clipper so peaks the limiter lets through bend instead of clipping flat.
    const toShaper = ctx.createGain();
    toShaper.gain.value = 1 / SOFTCLIP_RANGE;
    const shaper = ctx.createWaveShaper();
    shaper.curve = softClipCurve();
    // 2x: less aliasing while peaks bend, for about 2.7 ms of latency (4x cost about 4 ms).
    shaper.oversample = "2x";
    // Master FX, when used, goes between the master level and the limiter.
    this.limiter = limiter;
    this.master.connect(limiter).connect(toShaper).connect(shaper).connect(opts.output ?? ctx.destination);
    this.strips = Array.from({ length: 8 }, (_, t) => {
      const gain = ctx.createGain();
      gain.connect(this.master);
      const instrument: Instrument = t < 4
        ? new Synth(ctx, gain, t === 0 ? STAND_IN_PATCHES.synth1 : t === 1 ? STAND_IN_PATCHES.synth2 : STAND_IN_PATCHES.midi)
        : new Sampler(ctx, gain, opts.drumSamples?.[t - 4] ?? 0, DRUM_FALLBACK[t - 4]!);
      return { gain, instrument };
    });
  }

  /** Sets each drum track's own sample and decodes every sample the playback will use. */
  async loadDrums(drumSamples: readonly number[], flips: readonly (readonly number[])[], loader: SampleLoader): Promise<void> {
    await Promise.all(this.strips.slice(4).map(async (s, d) => {
      const sampler = s.instrument as Sampler;
      sampler.setSample(drumSamples[d] ?? 0);
      await sampler.load(flips[d] ?? [], loader);
    }));
  }

  /**
   * Plays the note tracks with the Nova voice: patches in track order (Synth 1, Synth 2, MIDI 1,
   * MIDI 2; 340 B each; null or missing keeps the stand-in). `moduleUrl` is the bundled nova worklet.
   * Returns the patch names now playing.
   */
  /**
   * `keepMacros`: the patches are edits of the ones playing (keep the automation's macro positions).
   * `tables`: Components' wavetables and LFO shapes, if found (null keeps the voice's stand-ins).
   */
  async useNova(moduleUrl: string, patches: readonly (Uint8Array | null)[], keepMacros = false, tables: NovaTableBytes | null = null): Promise<string[]> {
    await loadNovaWorklet(this.ctx, moduleUrl);
    const names: string[] = [];
    for (const t of [0, 1, 2, 3]) {
      const strip = this.strips[t]!, patch = patches[t];
      // A track the own synth is playing keeps it until useOwn says otherwise.
      if (!patch || strip.instrument instanceof OwnInstrument) continue;
      if (strip.instrument instanceof NovaInstrument) strip.instrument.setPatch(patch, keepMacros);
      else {
        strip.instrument.dispose();
        strip.instrument = new NovaInstrument(this.ctx, strip.gain, patch, { fx: this.fxOn, bpm: this.bpm, tables });
      }
      names.push((strip.instrument as NovaInstrument).name);
    }
    return names;
  }

  /**
   * Plays MIDI 1 / 2 with the CIRCUIT-HACKS own synth: one setup per track, null leaves that track
   * to useNova (call useOwn first). `moduleUrl` is the bundled worklet, the same as useNova's.
   */
  async useOwn(moduleUrl: string, setups: readonly (OwnSynthSetup | null)[]): Promise<void> {
    await loadNovaWorklet(this.ctx, moduleUrl);
    [2, 3].forEach((t, k) => {
      const strip = this.strips[t]!, setup = setups[k] ?? null;
      if (!setup) {
        // Back to a plain instrument; useNova gives it its patch.
        if (strip.instrument instanceof OwnInstrument) { strip.instrument.dispose(); strip.instrument = new Synth(this.ctx, strip.gain, STAND_IN_PATCHES.midi); }
        return;
      }
      if (strip.instrument instanceof OwnInstrument) { strip.instrument.setSetup(setup); return; }
      strip.instrument.dispose();
      strip.instrument = new OwnInstrument(this.ctx, strip.gain, setup);
    });
  }

  /**
   * Plays the project's sound settings: track levels and pans, sidechains, drum knobs, and the reverb
   * and delay with their sends. `moduleUrl` is the bundled worklet (the same as useNova's).
   */
  async useSound(moduleUrl: string, sound: SoundSettings, bpm: number): Promise<void> {
    await loadNovaWorklet(this.ctx, moduleUrl);
    this.bpm = bpm;
    if (!this.mixer) {
      // The settings go with the node, so an offline render has them from the first frame.
      const processorOptions: MixerInit = { sound, bpm, fx: this.fxOn };
      this.mixer = new AudioWorkletNode(this.ctx, MIXER_PROCESSOR, {
        numberOfInputs: 8, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: "explicit", processorOptions,
      });
      this.mixer.connect(this.master);
      this.strips.forEach((s, t) => { s.gain.disconnect(); s.gain.connect(this.mixer!, 0, t); });
    }
    this.hacks = !!sound.hacks;
    this.lfoClock.bpm = bpm;
    this.postMixer({ type: "sound", sound, bpm });
    this.postMixer({ type: "fx", on: this.fxOn });
    this.strips.forEach((s, t) => {
      if (s.instrument instanceof NovaInstrument) s.instrument.setBpm(bpm);
      const d = sound.drums[t - 4];
      if (d && s.instrument instanceof Sampler) {
        s.instrument.setKnobs(d.pitch, d.decay);
        s.instrument.setHacks(sound.hacks?.drums[t - 4] ?? null, this.lfoClock);
      }
    });
  }

  /**
   * Puts CIRCUIT-HACKS' Master FX on the master bus (the first call), with the panel's state.
   * `moduleUrl` is the bundled worklet (the same as useNova's).
   */
  async useMasterFx(moduleUrl: string, state: MasterFxState, bpm: number): Promise<void> {
    await loadNovaWorklet(this.ctx, moduleUrl);
    if (!this.masterFx) {
      const processorOptions: MasterFxInit = { state, bpm, fx: this.fxOn };
      this.masterFx = new AudioWorkletNode(this.ctx, MASTER_FX_PROCESSOR, {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: "explicit", processorOptions,
      });
      this.master.disconnect(this.limiter);
      this.master.connect(this.masterFx).connect(this.limiter);
    }
    this.postMasterFx({ type: "bpm", bpm });
    this.setMasterFx(state);
  }

  /** The panel changed. Does nothing until useMasterFx has run. */
  setMasterFx(state: MasterFxState): void {
    if (!this.masterFx) return;
    this.postMasterFx({ type: "state", state });
    this.sendThrow(state.throwSend);
  }

  /** Takes Master FX off the master bus (another firmware chosen). */
  removeMasterFx(): void {
    if (!this.masterFx) return;
    this.postMasterFx({ type: "stop" });
    this.master.disconnect(this.masterFx);
    this.masterFx.disconnect();
    this.master.connect(this.limiter);
    this.masterFx = null;
    this.sendThrow(null);
  }

  /** The schedule changed (an edit, a mute): the FX sequencer lets go until the next step says. */
  releaseFxSequencer(): void {
    const time = this.ctx.currentTime;
    for (const track of [0, 1]) this.postMasterFx({ type: "seq", time, track, value: 0 });
  }

  private sendThrow(value: number | null): void {
    if (value === this.throwSend) return;
    this.throwSend = value;
    this.postMixer({ type: "throw", value });
  }

  private postMasterFx(m: MasterFxMessage): void { this.masterFx?.port.postMessage(m); }

  /** The FX switch: off plays every track dry at unity, without patch effects or drum knobs. */
  setFx(on: boolean): void {
    this.fxOn = on;
    this.postMixer({ type: "fx", on });
    this.postMasterFx({ type: "fx", on });
    for (const s of this.strips) {
      if (s.instrument instanceof NovaInstrument) s.instrument.setFx(on);
      if (s.instrument instanceof Sampler) s.instrument.setKnobsEnabled(on);
    }
  }

  get fx(): boolean { return this.fxOn; }

  private postMixer(m: MixerMessage): void { this.mixer?.port.postMessage(m); }

  /** Plays scheduler messages. Messages without a track (clock, start, stop) are ignored here. */
  handle(msgs: readonly TimedMessage[]): void {
    const { perfMs, audioS } = this.clock();
    for (const m of msgs) {
      if (m.track === undefined) continue;
      const strip = this.strips[m.track];
      if (!strip) continue;
      const time = Math.max(audioS, audioS + (m.at - perfMs) / 1000);
      if (this.masterFx && !this.fxStarted) {
        this.fxStarted = true;
        this.postMasterFx({ type: "origin", time });
      }
      if (m.auto) {
        // Automation: macros to the Nova voice, codes to the own synth, drum pitch and decay to the sampler, the rest to the mixer.
        const { target, index, value } = m.auto;
        this.listener?.({ time, track: m.track, bytes: [...m.bytes] });
        if (target === "macro") { if (strip.instrument instanceof NovaInstrument) strip.instrument.automate(time, index ?? 0, value); }
        else if (target === "ownCode") { if (strip.instrument instanceof OwnInstrument) strip.instrument.setCode(time, index ?? 0, value); }
        else if (target === "ownStep") continue;   // resolved into ownCode before playback
        else if (target === "fxSeq") this.postMasterFx({ type: "seq", time, track: m.track - 2, value });
        else if (target === "drumPitch" || target === "drumDecay") { if (strip.instrument instanceof Sampler) strip.instrument.automate(time, target === "drumPitch" ? "pitch" : "decay", value); }
        else this.postMixer({ type: "auto", time, track: m.track, target, value });
        continue;
      }
      const kind = (m.bytes[0] ?? 0) & 0xf0, a = m.bytes[1] ?? 0, b = m.bytes[2] ?? 0;
      this.listener?.({ time, track: m.track, bytes: [...m.bytes], ...(m.sample !== undefined ? { sample: m.sample } : {}) });
      if (kind === 0x90 && b > 0) {
        if (this.hacks && !this.started) {
          this.started = true;
          this.lfoClock.origin = time;
          this.postMixer({ type: "origin", time });
        }
        if (this.hacks && m.track < 4) this.postMixer({ type: "note", time, track: m.track });
        strip.instrument.noteOn({ time, note: a, velocity: b, ...(m.sample !== undefined ? { sample: m.sample } : {}) });
        if (m.track >= 4) {
          this.postMixer({ type: "trigger", time, drum: m.track - 4 });   // the sidechains listen to drum hits
          for (const s of this.strips) if (s.instrument instanceof OwnInstrument) s.instrument.drumHit(time, m.track - 4);
        }
      }
      else if (kind === 0x80 || kind === 0x90) strip.instrument.noteOff(time, a);
      else if (kind === 0xb0) strip.instrument.control(time, a, b);
    }
  }

  /**
   * Resolves once the worklets (note instruments and mixer) have everything sent so far. An offline
   * render must wait for this after handle(), or it can finish without the notes.
   */
  async sync(): Promise<void> {
    await Promise.all([
      ...this.strips.map((s) => s.instrument.sync?.()),
      this.mixer ? syncNode(this.mixer) : undefined,
      this.masterFx ? syncNode(this.masterFx) : undefined,
    ]);
  }

  /** Every track silent now. */
  silence(): void {
    this.started = false;
    this.fxStarted = false;
    this.postMasterFx({ type: "stop" });
    for (const s of this.strips) s.instrument.silence(this.ctx.currentTime);
    this.postMixer({ type: "clear" });
  }

  setTrackLevel(track: number, level: number): void {
    const s = this.strips[track];
    if (s) s.gain.gain.setTargetAtTime(Math.max(0, Math.min(1, level)), this.ctx.currentTime, 0.01);
  }

  dispose(): void { for (const s of this.strips) s.instrument.dispose(); }
}

/** Decodes a WAV the service returned. */
export function wavLoader(ctx: BaseAudioContext, fetchBytes: (index: number) => Promise<Uint8Array>): SampleLoader {
  return async (index) => {
    const bytes = await fetchBytes(index);
    const copy = bytes.slice().buffer; // decodeAudioData detaches its input
    return ctx.decodeAudioData(copy);
  };
}
