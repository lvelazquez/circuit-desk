import { describe, expect, it } from "vitest";
import { MasterFx, fxSeqRandom } from "./chain.ts";
import { Compressor } from "./compressor.ts";
import { Digitise, type Frame } from "./dsp.ts";
import * as P from "./params.ts";
import { activePads, gestureOn, initialMasterFx, masterFxReduce, SLOT_GESTURE, type MasterFxAction, type MasterFxState } from "./state.ts";

const SR = 48_000;
const apply = (s: MasterFxState, ...actions: MasterFxAction[]): MasterFxState => actions.reduce(masterFxReduce, s);

/** Runs `seconds` of a sine through the chain from frame `start`, in 128-frame blocks; returns the left output. */
function run(fx: MasterFx, seconds: number, start = 0, hz = 440, amp = 0.5): Float32Array {
  const n = Math.round(seconds * SR), out = new Float32Array(n);
  for (let at = 0; at < n; at += 128) {
    const len = Math.min(128, n - at);
    const input = Float32Array.from({ length: len }, (_, i) => amp * Math.sin((2 * Math.PI * hz * (start + at + i)) / SR));
    const left = new Float32Array(len), right = new Float32Array(len);
    fx.process(input, input, left, right, start + at, len);
    out.set(left, at);
  }
  return out;
}
const rms = (x: Float32Array, from = 0, to = x.length): number => Math.sqrt(x.subarray(from, to).reduce((s, v) => s + v * v, 0) / (to - from));

describe("Master FX knobs", () => {
  it("maps the ends of each table", () => {
    expect([P.gaterDivision(0), P.gaterDivision(80), P.gaterDivision(127)]).toEqual([1, 8, 32]);
    expect([P.digitiseHold(0), P.digitiseHold(127), P.digitiseShift(0), P.digitiseShift(127)]).toEqual([1, 32, 0, 21]);
    expect([P.freePeriodMs(0), P.freePeriodMs(127)]).toEqual([20000, 100]);
    expect(P.lfoRate(127)).toEqual({ free: 104 });
    // The centre's left neighbour is 1/16T, the left end 8 bars.
    expect([P.lfoRate(63), P.lfoRate(0)]).toEqual([{ division: 0 }, { division: 15 }]);
    expect([P.mfxTriangle(0, 1000), P.mfxTriangle(499, 1000), P.mfxTriangle(500, 1000), P.mfxTriangle(999, 1000)]).toEqual([0, 127, 127, 0]);
    expect([P.lfoSweep(0, 64, 40), P.lfoSweep(127, 64, 40), P.lfoSweep(127, 120, 127)]).toEqual([44, 84, 127]);
  });

  it("shapes Digitise's amount from its start: a decay to the right of the middle, an attack to the left", () => {
    expect(P.digitiseEnvelope(64, 100)).toBeNull();
    expect([P.digitiseEnvelope(74, 0), P.digitiseEnvelope(74, 120), P.digitiseEnvelope(54, 0), P.digitiseEnvelope(54, 120)]).toEqual([127, 0, 0, 127]);
  });

  it("stops the tape and starts it again for the mechanical gesture", () => {
    expect(P.gestureValues(0, [0, 0, 0, 0])).toEqual({ speed: 127, repeat: 127 });
    expect(P.gestureValues(127, [0, 0, 0, 0])).toEqual({ speed: 64, repeat: 127 });
    // The back spin throws the tape backwards.
    expect(P.gestureValues(0, [0, 96, 0, 0]).speed).toBeLessThan(64);
    // The rattle closes the repeat.
    expect(P.gestureValues(120, [0, 127, 0, 0]).repeat).toBeLessThan(10);
  });
});

describe("Master FX pads", () => {
  const s = initialMasterFx();

  it("holds while pressed, latches, and a tap on a latched effect switches it off", () => {
    expect(activePads(apply(s, { type: "padDown", pad: 0 }))).toBe(1);
    expect(activePads(apply(s, { type: "padDown", pad: 0 }, { type: "padUp", pad: 0 }))).toBe(0);
    const latched = apply(s, { type: "padDown", pad: 4, latch: true }, { type: "padUp", pad: 4 });
    expect(activePads(latched)).toBe(1 << 4);
    expect(activePads(apply(latched, { type: "padDown", pad: 4 }, { type: "padUp", pad: 4 }))).toBe(0);
    expect(activePads(apply(latched, { type: "releaseHeld" }))).toBe(1 << 4);
    expect(activePads(apply(latched, { type: "releaseAll" }))).toBe(0);
  });

  it("throws every track into the delay only while Digitise is held by hand", () => {
    expect(apply(s, { type: "padDown", pad: 3 }).throwSend).toBe(100);
    expect(apply(s, { type: "padDown", pad: 3 }, { type: "padUp", pad: 3 }).throwSend).toBeNull();
    expect(apply(s, { type: "padDown", pad: 3, latch: true }).throwSend).toBeNull();
    expect(apply(s, { type: "knob", set: 2, k: 2, value: 0 }, { type: "padDown", pad: 3 }).throwSend).toBeNull();
  });

  it("copies the knobs into a slot, and gives them back when the slot is pressed", () => {
    const assigned = apply(s, { type: "knob", set: 0, k: 1, value: 33 }, { type: "assign", slot: 0, effect: 0 }, { type: "knob", set: 0, k: 1, value: 99 });
    const pressed = apply(assigned, { type: "slotDown", slot: 0 });
    expect([activePads(pressed), pressed.knobs[1]]).toEqual([1, 33]);
    expect(activePads(apply(pressed, { type: "slotUp", slot: 0 }))).toBe(0);
    expect(apply(s, { type: "slotDown", slot: 2 })).toBe(s);
    const gesture = apply(s, { type: "assign", slot: 1, effect: SLOT_GESTURE }, { type: "slotDown", slot: 1 });
    expect(gestureOn(gesture)).toBe(true);
  });

  it("brings a still-held Glitch slot's knobs back when the other is let go", () => {
    const two = apply(s, { type: "knob", set: 4, k: 0, value: 10 }, { type: "assign", slot: 0, effect: 5 }, { type: "knob", set: 4, k: 0, value: 90 }, { type: "assign", slot: 1, effect: 5 },
      { type: "slotDown", slot: 0 }, { type: "slotDown", slot: 1 });
    expect(two.knobs[16]).toBe(90);
    expect(apply(two, { type: "slotUp", slot: 1 }).knobs[16]).toBe(10);
  });

  it("starts from what a project stores", () => {
    const loaded = apply(s, { type: "load", stored: { knobs: Array(20).fill(7), compressorAttack: 20, compressorRelease: 90, slots: [{ effect: 4, knobs: [1, 2, 3, 4] }], gestureKnobs: [9, 8, 7, 6] } });
    expect([loaded.knobs[19], loaded.gestureKnobs, loaded.slots[0], loaded.slots[1], loaded.compressor]).toEqual([7, [9, 8, 7, 6], { effect: 4, knobs: [1, 2, 3, 4] }, null, { on: false, attack: 20, release: 90 }]);
  });
});

describe("Master FX audio", () => {
  it("passes the master bit for bit with nothing on", () => {
    const out = run(new MasterFx(SR, initialMasterFx()), 0.1);
    expect(out[1000]).toBe(Math.fround(0.5 * Math.sin((2 * Math.PI * 440 * 1000) / SR)));
  });

  it("gates a bar in eighths at the default division and depth", () => {
    const s = apply(initialMasterFx(), { type: "padDown", pad: 0, latch: true }, { type: "knob", set: 0, k: 3, value: 0 });
    const fx = new MasterFx(SR, s);
    fx.setBpm(120);
    // 2 s bar / 8 = 250 ms; width 64 → 64 of 128 open.
    const out = run(fx, 0.5);
    expect(rms(out, 0.02 * SR, 0.1 * SR)).toBeGreaterThan(0.3);
    expect(rms(out, 0.15 * SR, 0.24 * SR)).toBeLessThan(0.001);
    expect(rms(out, 0.27 * SR, 0.35 * SR)).toBeGreaterThan(0.3);
  });

  it("filters with the low and the high pass, the high pass winning when both are on", () => {
    // A still sweep (depth 0) at the middle of the table.
    const still = apply(initialMasterFx(), { type: "knob", set: 1, k: 1, value: 0 }, { type: "knob", set: 1, k: 2, value: 0 }, { type: "knob", set: 1, k: 3, value: 60 });
    const level = (pad: number[], hz: number): number => rms(run(new MasterFx(SR, apply(still, ...pad.map((p) => ({ type: "latch" as const, pad: p })))), 0.2, 0, hz, 0.25), 0.1 * SR);
    expect(level([1], 60)).toBeGreaterThan(5 * level([1], 12000));
    expect(level([2], 12000)).toBeGreaterThan(5 * level([2], 60));
    expect(level([1, 2], 12000)).toBeCloseTo(level([2], 12000), 5);
  });

  it("holds samples and drops bits with Digitise", () => {
    const d = new Digitise(), out: number[] = [];
    for (let i = 0; i < 8; i++) { const f: Frame = [0.1 * (i + 1), 0]; d.process(f, 4, 20); out.push(f[0]); }
    // Held for 4 frames, to steps of 2^20 / 2^23 = 0.125.
    expect(out).toEqual([0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5]);
  });

  it("replaces the master with the recent audio while the Glitch is on", () => {
    const fx = new MasterFx(SR, initialMasterFx());
    run(fx, 0.1);
    // Speed 64 = stopped: the output holds one sample of the ring.
    fx.set(apply(initialMasterFx(), { type: "knob", set: 4, k: 0, value: 64 }, { type: "latch", pad: 5 }));
    const out = run(fx, 0.1, 0.1 * SR);
    expect(rms(out.map((v, i) => (i > 1000 ? v - out[i - 1]! : 0)), 1000)).toBeLessThan(1e-4);
  });

  it("stops the sound with the gesture and lets it come back", () => {
    const fx = new MasterFx(SR, initialMasterFx());
    run(fx, 0.2);
    const held = apply(initialMasterFx(), { type: "gestureKnob", k: 2, value: 20 }, { type: "gestureKnob", k: 3, value: 20 }, { type: "gesture", down: true });
    fx.set(held);
    const stopped = run(fx, 0.5, 0.2 * SR);
    const change = (x: Float32Array, from: number): number => rms(x.map((v, i) => (i ? v - x[i - 1]! : 0)), from);
    expect(change(stopped, 0.4 * SR)).toBeLessThan(1e-4);
    fx.set(apply(held, { type: "gesture", down: false }));
    expect(change(run(fx, 0.5, 0.7 * SR), 0.4 * SR)).toBeGreaterThan(0.01);
  });

  it("turns the sound down with the compressor", () => {
    const c = new Compressor(SR);
    let out = 0;
    for (let i = 0; i < SR; i++) { const f: Frame = [1, 1]; c.process(f); out = f[0]; }
    // 4:1 above -12 dBFS: 0 dBFS in, -9 dB out.
    expect(20 * Math.log10(out)).toBeCloseTo(-9.03, 1);
  });
});

describe("the FX sequencer on the master", () => {
  const gate = apply(initialMasterFx(), { type: "knob", set: 0, k: 2, value: 0 }, { type: "knob", set: 0, k: 3, value: 0 });

  it("plays an empty slot's default effect for as long as the step says", () => {
    const fx = new MasterFx(SR, gate);
    fx.setBpm(120);
    // Slot 26 (value 1) is empty: pad 1, the Gater, closed after 8/128 of its 250 ms period.
    fx.sequence(0.1 * SR, 0, 1);
    fx.sequence(0.3 * SR, 0, 0);
    const out = run(fx, 0.4);
    expect(rms(out, 0, 0.09 * SR)).toBeGreaterThan(0.3);
    expect(rms(out, 0.15 * SR, 0.29 * SR)).toBeLessThan(0.001);
    expect(rms(out, 0.31 * SR)).toBeGreaterThan(0.3);
  });

  it("loads an assigned slot's knobs, and lets go when the transport stops", () => {
    const s = apply(gate, { type: "knob", set: 0, k: 1, value: 0 }, { type: "assign", slot: 3, effect: 0 }, { type: "knob", set: 0, k: 1, value: 127 });
    const fx = new MasterFx(SR, s);
    fx.sequence(0, 1, 4);
    // Depth 0 from the slot's copy: the gate does nothing.
    expect(rms(run(fx, 0.2), 0.1 * SR)).toBeGreaterThan(0.3);
    fx.stop();
    expect(run(fx, 0.01, 0.2 * SR)[100]).toBeCloseTo(0.5 * Math.sin((2 * Math.PI * 440 * (0.2 * SR + 100)) / SR), 6);
  });

  it("draws once for a random step, from the tick it starts on", () => {
    const fx = new MasterFx(SR, gate);
    fx.setBpm(120);
    fx.setOrigin(0);
    // At 120 BPM tick 6 (the second 1/16) is frame 6000; the pick holds whatever the clock does next.
    const pick = fxSeqRandom(gate.slots, 6);
    fx.sequence(6000, 0, 15);
    run(fx, 0.5);
    expect((fx as unknown as { seq: number[] }).seq[0]).toBe(pick + 1);
  });

  it("picks a random slot among those that play something, the same for a step", () => {
    const slots = [{ effect: 0, knobs: [0, 0, 0, 0] }, null, null, null, null];
    const seen = new Set(Array.from({ length: 200 }, (_, i) => fxSeqRandom(slots, i * 6)));
    expect([...seen].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(fxSeqRandom(slots, 12)).toBe(fxSeqRandom(slots, 12));
  });
});
