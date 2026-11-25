/// <reference lib="dom" />
// The CIRCUIT-HACKS own synth behind the engine's Instrument interface: an AudioWorkletNode (the
// processor is in nova/worklet.ts, the same bundle) driven by messages. Load that module first.
import type { Instrument, NoteOn } from "../types.ts";
import { syncNode } from "../nova/sync.ts";
import { OWN_PROCESSOR, type OwnInit, type OwnMessage } from "./protocol.ts";
import { laneCodes, laneValue } from "./lanes.ts";
import type { OwnSynthSetup } from "./types.ts";
import { DEFAULT_TEMPLATE_CCS } from "@circuit-desk/ncs";

const signatureOf = (s: OwnSynthSetup): string =>
  `${s.bpm}|${s.pad.join()}|${s.fm8?.join() ?? ""}|${[...(s.assets?.samples?.keys() ?? [])].join()}|${s.assets?.wavetables?.size ?? 0}`;

export class OwnInstrument implements Instrument {
  private readonly node: AudioWorkletNode;
  private signature: string;
  private codes: readonly number[];
  private readonly laneCcs: readonly number[];

  /**
   * The setup goes with the node, so an offline render has it from the first frame. `laneCcs`: the CC
   * each knob lane arrives as (the arranger's MIDI template).
   */
  constructor(ctx: BaseAudioContext, out: AudioNode, setup: OwnSynthSetup, laneCcs: readonly number[] = DEFAULT_TEMPLATE_CCS) {
    this.signature = signatureOf(setup);
    this.codes = laneCodes(setup.pad);
    this.laneCcs = laneCcs;
    const processorOptions: OwnInit = { setup };
    this.node = new AudioWorkletNode(ctx, OWN_PROCESSOR, { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions });
    this.node.connect(out);
  }

  /** A new patch. The same one again is not sent, so an edit while playing keeps held notes and automation. */
  setSetup(setup: OwnSynthSetup): void {
    const signature = signatureOf(setup);
    if (signature === this.signature) return;
    this.signature = signature;
    this.codes = laneCodes(setup.pad);
    this.post({ type: "setup", setup });
  }
  noteOn({ time, note, velocity, sample }: NoteOn): void { this.post({ type: "on", time, note, velocity, ...(sample !== undefined ? { sample } : {}) }); }
  noteOff(time: number, note: number): void { this.post({ type: "off", time, note }); }

  control(time: number, cc: number, value = 0): void {
    if (cc === 120 || cc === 123) { this.silence(time); return; }
    const code = this.codes[this.laneCcs.indexOf(cc)];
    if (code) this.setCode(time, code, laneValue(code, value));
  }

  /** An automation lane moved one of the own synth's codes (1..34). */
  setCode(time: number, code: number, value: number): void { this.post({ type: "code", time, code, value }); }
  drumHit(time: number, drum: number): void { this.post({ type: "drum", time, drum }); }
  silence(time: number): void { this.post({ type: "silence", time }); }

  sync(): Promise<void> { return syncNode(this.node); }

  dispose(): void {
    this.silence(0);
    this.node.disconnect();
    this.node.port.close();
  }

  private post(m: OwnMessage): void { this.node.port.postMessage(m); }
}
