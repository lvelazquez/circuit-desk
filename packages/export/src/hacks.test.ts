import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import * as N from "@circuit-desk/ncs";
import { blankProject, setArp, setChains, setStepDrummer, withScn3, withXln1 } from "../../ncs/src/testing.ts";
import { arrange, type Arrangement, type MidiNote } from "./arrange.ts";
import { arpNotes, moveDegrees, mutatePitch, mutateSample, ruleChain, type PlacedArp } from "./hacks.ts";
import { realise } from "./steps.ts";

/** Note unit `u` of step `s` in pattern `i` of note track `t`, one step long. */
function put(b: Uint8Array, s: number, note: number, o: { t?: number; i?: number; u?: number; gate?: number; vel?: number; b2?: number; b3?: number } = {}): void {
  const at = N.notePatternOffset(o.t ?? 0, o.i ?? 0) + s * N.STEP, u = o.u ?? 0;
  b[at]! |= 1 << u;
  if (o.b2 !== undefined) b[at + 2] = o.b2;
  if (o.b3 !== undefined) b[at + 3] = o.b3;
  b.set([note, o.gate ?? 6, 0, o.vel ?? 100], at + 4 + 4 * u);
}
/** Pattern `i` of Synth 1 from step 1 to step `n`. */
const steps = (b: Uint8Array, n: number, i = 0): void => { b[N.notePatternOffset(0, i) + N.SETT] = n - 1; };
const lay = (b: Uint8Array, opts: Parameters<typeof arrange>[1] = {}): Arrangement => arrange(N.openProject(b), { hacks: true, ...opts });
const at = (notes: readonly MidiNote[]): [number, number][] => notes.map((n) => [n.tick, n.pitch]);
/** A random source that always returns `v`. */
const always = (v: number) => (): number => v;

describe("CIRCUIT-HACKS playback", () => {
  it("is off unless asked: the stored features change nothing", () => {
    const b = blankProject();
    put(b, 0, 60, { b2: 5, b3: 1 }); put(b, 0, 64, { u: 1 });
    b[N.notePatternOffset(0, 0) + N.SETT + 7] = 1;
    setArp(b, 0, 0, 0x80);
    const plain = blankProject();
    put(plain, 0, 60); put(plain, 0, 64, { u: 1 });
    expect(arrange(N.openProject(b))).toEqual(arrange(N.openProject(plain)));
  });

  it("changes nothing in a project without them, apart from asking", () => {
    const b = blankProject();
    put(b, 0, 60);
    expect(lay(b)).toEqual(arrange(N.openProject(b)));
  });

  it("plays a step on the last of every n plays of its pattern, counting on across passes", () => {
    const b = blankProject();
    put(b, 0, 60, { b3: 2 });                    // frequency 3
    const a = lay(b, { repeats: 2 }), length = a.length / 2;
    const rng = always(0);
    expect(realise(a, rng, 0)[0]!.notes).toEqual([]);
    // Plays 2 and 3 (0-based) are the first and second of pass 1.
    expect(at(realise(a, rng, 1)[0]!.notes)).toEqual([[0, 60]]);
    expect(at(realise(a, rng, 2)[0]!.notes)).toEqual([[length, 60]]);
    expect(a.tracks[0]!.notes).toHaveLength(2);   // files keep every note
  });

  it("mutates to another note of the scale or an octave, by chance", () => {
    const m = { level: 1, factor: 1, root: 0, scale: [0, 2, 4, 5, 7, 9, 11] };
    expect(mutatePitch(60, m, always(0.99))).toBe(60);
    expect(mutatePitch(60, m, always(0))).toBe(62);
    expect(mutatePitch(60, { ...m, level: 4 }, always(0))).toBe(72);
    expect(mutatePitch(60, { ...m, level: 6 }, (() => { const v = [0, 0.9]; return () => v.shift()!; })())).toBe(48);
    expect(mutateSample(7, { level: 1, factor: 8 }, always(0))).toBe(0);   // wraps inside its row
    expect(mutateSample(60, { level: 4, factor: 8 }, always(0))).toBe(4);  // a row on, around the 64
  });

  it("applies a step's mutate level on each pass, relative to the scale root", () => {
    const b = blankProject();
    b[N.SCALE_ROOT_AT] = 2;
    put(b, 0, 60, { b2: 4 });
    const a = lay(b);
    expect(at(realise(a, always(0))[0]!.notes)).toEqual([[0, 74]]);
    expect(at(realise(a, always(0.99))[0]!.notes)).toEqual([[0, 62]]);
  });

  it("raises, lowers or stretches a note with its dynamics", () => {
    const b = blankProject();
    put(b, 0, 60, { b3: 2 << 4, gate: 24 });     // accent
    put(b, 1, 62, { b3: 1 << 4 });               // ghost
    const notes = realise(lay(b), always(0.2))[0]!.notes;
    expect(notes[0]).toMatchObject({ velocity: 113, dur: 440 });   // + 13, and 7/64 of its 24 micro steps shorter
    expect(notes[1]).toMatchObject({ velocity: 74, dur: 120 });    // - 26, the length kept
  });

  it("moves drum hits' sample and velocity and adds a roller", () => {
    const b = blankProject();
    const d = N.drumPatternOffset(0, 0);
    b[d] = 90;
    b[d + 0x88] = 1 | (1 << 6);                  // low dynamics, mutate level 1
    b[N.TAIL + 998] = 0x44; b[N.TAIL + 999] = 0x51;
    b[N.DRUM_BLOCK] = 10;
    const notes = realise(lay(b), always(0))[4]!.notes;
    expect(notes.map((n) => [n.tick, n.velocity, n.sample])).toEqual([[0, 58, 11], [60, 58, 11]]);
  });

  it("plays the fractal and deconstructed orders and lengthens the pattern", () => {
    const b = blankProject();
    put(b, 0, 60); put(b, 1, 62); put(b, 2, 64);
    steps(b, 3);
    b[N.notePatternOffset(0, 0) + N.SETT + 3] = 1;      // the stock's direction is overridden
    b[N.notePatternOffset(0, 0) + N.SETT + 7] = 1;
    const a = lay(b, { pattern: 1 });
    expect(a.tracks[0]!.notes.slice(0, 6).map((n) => n.pitch)).toEqual([60, 60, 62, 60, 62, 64]);
    expect(a.tracks[0]!.patterns[0]!.length).toBe(6 * 120);
    expect(a.tracks[0]!.plays[0]!.order).toEqual([0, 0, 1, 0, 1, 2]);
  });

  it("plays a track's pattern groups instead of its chain, when the chain mode is on", () => {
    const b = blankProject();
    for (let i = 0; i < 3; i++) put(b, 0, 60 + i, { i });
    setChains(b, { live: 1 });
    // A = patterns 1-2 twice, B = pattern 3 once.
    const word = (1 << 3) | (1 << 6) | (2 << 10) | 0x40000000;
    const file = withScn3(b, { current: { 0: word } });
    const a = lay(file, { source: "current" });
    expect(a.tracks[0]!.plays.map((p) => p.pattern)).toEqual([0, 1, 0, 1, 2]);
    expect(arrange(N.openProject(file), { source: "current" }).tracks[0]!.plays.map((p) => p.pattern)).toEqual([0]);
    setChains(b, { live: 0 });
    expect(lay(withScn3(b, { current: { 0: word } }), { source: "current" }).tracks[0]!.plays).toHaveLength(1);
  });

  it("takes each scene's chains and repeats", () => {
    const b = blankProject();
    for (let i = 0; i < 4; i++) put(b, 0, 60 + i, { i });
    for (const e of [0, 1]) b[N.SCENE0 + e * N.SCENE_SIZE + N.SCENE_SAVED] = 1;
    b[N.CHAIN0] = 0; b[N.CHAIN0 + 1] = 1;
    setChains(b, { sceneModes: [1, 1], repeats: [2, 1] });
    const a = lay(withScn3(b, { scenes: { 0: { 0: 1 | (1 << 3) }, 1: { 0: 3 } } }));
    expect(a.tracks[0]!.plays.map((p) => p.pattern)).toEqual([1, 2, 1, 2, 3]);
    expect(a.scenes.map((s) => s.length / 1920)).toEqual([4, 1]);
  });

  it("arpeggiates a step's chord in the order its notes were entered", () => {
    const b = blankProject();
    put(b, 0, 67, { gate: 24 }); put(b, 0, 60, { u: 1, gate: 24 }); put(b, 0, 64, { u: 2, gate: 24 });
    setArp(b, 0, 0, 0x80);                        // up: the order entered, a step each
    const a = lay(b);
    expect(at(a.tracks[0]!.notes)).toEqual([[0, 67], [120, 60], [240, 64], [360, 67]]);
    expect(a.tracks[0]!.notes.map((n) => n.dur)).toEqual([120, 120, 120, 120]);
    expect(at(realise(a, always(0))[0]!.notes)).toEqual(at(a.tracks[0]!.notes));
    expect(at(a.tracks[0]!.patterns[0]!.notes)).toEqual(at(a.tracks[0]!.notes));
  });

  it("lets frequency silence a whole arpeggio", () => {
    const b = blankProject();
    put(b, 0, 60, { b3: 1 }); put(b, 0, 64, { u: 1 });
    setArp(b, 0, 0, 0x80);
    const a = lay(b);
    expect(realise(a, always(0), 0)[0]!.notes).toEqual([]);
    expect(realise(a, always(0), 1)[0]!.notes).toHaveLength(1);
  });

  it("walks the arpeggio's orders and modifiers", () => {
    const placed = (order: N.Arpeggiator["order"], extra: Partial<N.Arpeggiator> = {}): PlacedArp => ({
      chord: [60, 62, 64].map((note) => ({ note, velocity: 100, gate: 48 })), micro: 0, length: 48, stepTicks: 120, arpTicks: 120,
      arp: { order, rate: null, spread: 0, octaveEvery: 0, groove: 0, reset: 0, ...extra }, root: 0, scale: [], frequency: 1, tick: 0, end: 960, pattern: 0, play: 0,
    });
    const pitches = (p: PlacedArp): number[] => arpNotes([p], null).map((n) => n.pitch);
    expect(pitches(placed("down"))).toEqual([64, 62, 60, 64, 62, 60, 64, 62]);
    expect(pitches(placed("pingpong"))).toEqual([60, 62, 64, 62, 60, 62, 64, 62]);
    expect(pitches(placed("deconstructed"))).toEqual([60, 64, 62, 60, 64, 62, 60, 64]);
    expect(pitches(placed("fractal"))).toEqual([60, 60, 62, 60, 62, 64, 60, 60]);
    expect(pitches(placed("up", { spread: 1 }))).toEqual([60, 62, 64, 72, 74, 76, 60, 62]);
    expect(pitches(placed("up", { reset: 1 }))).toEqual([60, 62, 64, 60, 60, 62, 64, 60]);
    expect(arpNotes([placed("up", { groove: 2 })], null).map((n) => n.tick).slice(0, 4)).toEqual([0, 160, 240, 400]);
  });
});

/** Note `note` on step `s` of MIDI 1's first pattern, and its two row lanes. */
function midiStep(b: Uint8Array, s: number, note: number, row1?: number, row2?: number): void {
  put(b, s, note, { t: 2 });
  const lane = N.notePatternOffset(2, 0) + N.LANE0;
  if (row1 !== undefined) b[lane + s * 6] = row1;
  if (row2 !== undefined) b[lane + N.LANE + s * 6] = row2;
}
function clearLanes(b: Uint8Array): void {
  b.fill(0xff, N.notePatternOffset(2, 0) + N.LANE0, N.notePatternOffset(2, 0) + N.LANE0 + 12 * N.LANE);
}
const own = (a: Arrangement, rng = always(0)): [number, number | undefined, number][] =>
  realise(a, rng)[2]!.auto.filter((e) => e.target === "ownCode").map((e) => [e.tick, e.index, e.value]);

describe("CIRCUIT-HACKS on MIDI 1 / 2", () => {
  it("plays the extra lanes as own-synth values at each step's start and middle", () => {
    const b = blankProject();
    clearLanes(b);
    put(b, 0, 60, { t: 2 });
    // Code 5 (not a knob lane) and code 8 (knob lane 2's: left to the stock lane).
    const file = withXln1(b, { 0: [{ code: 5, points: [[0, 0, 10], [1, 1, 20]] }, { code: 8, points: [[0, 0, 99]] }] });
    const a = lay(file, { pattern: 1 });
    expect(own(a)).toEqual([[0, 5, 10], [180, 5, 20]]);
    expect(a.tracks[2]!.patterns[0]!.auto.map((e) => e.index)).toEqual([5, 5]);
    expect(arrange(N.openProject(file), { pattern: 1 }).tracks[2]!.auto).toEqual([]);
  });

  it("adds the step-drummer's offsets to the patch's values and takes its lanes off the knobs", () => {
    const b = blankProject();
    clearLanes(b);
    // Row 1 → FM (code 33), row 2 → wave (code 19).
    setStepDrummer(b, 0, { destination: 3, page2: 2, pad: (pad) => { pad[6 + 18] = 40; pad[32 + 6] = 10; } });
    midiStep(b, 0, 60, 74, 54);
    midiStep(b, 1, 62);
    const a = lay(b, { pattern: 1 });
    const patch = N.readProjectOwnSynth(N.openProject(b), 0)!.patch;
    const fm = patch.codes[32]!, wave = patch.codes[18]!;
    expect(own(a)).toEqual([[0, 33, fm + 10], [0, 19, wave - 10], [120, 33, fm], [120, 19, wave]]);
    expect(a.tracks[2]!.ccs).toEqual([]);
    expect(a.tracks[2]!.notes.map((n) => n.pitch)).toEqual([60, 62]);
  });

  it("moves the notes by degrees with the pitch-velocity switch, not the pitch", () => {
    const b = blankProject();
    clearLanes(b);
    setStepDrummer(b, 0, { destination: 0, pitchVelocity: true });
    midiStep(b, 0, 60, 64 + 16);                 // two degrees up
    midiStep(b, 1, 60, 64 - 8);                  // one down
    const a = lay(b, { pattern: 1 });
    const { type, root } = N.readScale(N.openProject(b)), scale = N.SCALE_INTERVALS[type]!;
    expect(a.tracks[2]!.notes.map((n) => n.pitch - root)).toEqual([moveDegrees(60, 2, root, scale), moveDegrees(60, -1, root, scale)]);
    expect(own(a)).toEqual([]);
    expect(moveDegrees(60, 2, 0, [0, 2, 4, 5, 7, 9, 11])).toBe(64);
    expect(moveDegrees(127, 1, 0, [0])).toBe(127);
  });

  it("silences a jump sequencer's notes", () => {
    const b = blankProject();
    put(b, 0, 60, { t: 2 });
    b.set([5, 0, 0xa7], N.TAIL + 364);
    const a = lay(b, { pattern: 1 });
    expect(a.tracks[2]!.notes).toEqual([]);
    expect(a.warnings.join()).toContain("jump sequencer for Drum 1");
  });

  it("plays a mutate list in place of the chain", () => {
    const b = blankProject();
    for (let i = 0; i < 4; i++) put(b, 0, 60 + i, { i });
    const t = N.TAIL + 367;
    b.set([0xb7, 1, 0, 0x34, 0x12, 0, 0], t);
    b[t + 7] = (1 + 0x34 + 0x12) ^ 0x5a;
    b[N.CHAIN0 + 4] = 0; b[N.CHAIN0 + 5] = 3;      // Synth 1's chain: patterns 1-4
    const a = lay(b, { source: "current" });
    expect(N.readChains(N.openProject(b)).tracks[0]).toEqual({ first: 0, last: 3 });
    expect(a.tracks[0]!.plays.map((p) => p.pattern)).toEqual([2, 1, 1, 3]);
  });

  it("follows the RC builds' rules: A n times, then B, then C", () => {
    const rule = (times: number, to: number, then: number | null = null): N.ChainRule => ({ times, b: to, c: then });
    expect(ruleChain([rule(3, 1, 2)], 0, 0)).toEqual([0, 0, 0, 1, 0, 0, 0, 2]);
    expect(ruleChain([rule(2, 1)], 0, 0)).toEqual([0, 0, 1]);
    expect(ruleChain([null, null], 0, 1)).toEqual([0, 1]);
    const b = blankProject();
    put(b, 0, 60); put(b, 0, 62, { i: 1 });
    setChains(b, { live: 1 });
    b.set([2, 2, 0], N.notePatternOffset(0, 0) + N.SETT + 4);
    expect(lay(b, { source: "current" }).tracks[0]!.plays.map((p) => p.pattern)).toEqual([0, 0, 1]);
  });
});

const CARD = process.env["CIRCUIT_DESK_CARD"] ?? join(homedir(), "Circuit Desk", "Card copy", "2026-11-19");
const TRACKS = join(CARD, "Tracks");
function projects(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) projects(p, out);
    else if (/\.ncs$/i.test(name)) out.push(p);
  }
  return out;
}

describe.skipIf(!existsSync(TRACKS))(`CIRCUIT-HACKS playback of the card copy at ${CARD}`, () => {
  it("arranges every stock project the same with the option on", () => {
    const differ: string[] = [];
    for (const f of existsSync(TRACKS) ? projects(TRACKS) : []) {
      const p = N.openProject(new Uint8Array(readFileSync(f)));
      if (JSON.stringify(arrange(p, { hacks: true })) !== JSON.stringify(arrange(p))) differ.push(relative(CARD, f));
    }
    expect(differ).toEqual([]);
  });
});

describe("step mods as the release candidates read them", () => {
  const rc = (b: Uint8Array, repeats = 1): Arrangement => lay(b, { stepMods: "rc", repeats });

  it("draws a scale note and an octave by RC4's chances", () => {
    const m = { level: 3, factor: 1, rc: true as const, root: 0, scale: [0, 2, 3, 5, 7, 8, 10] };
    expect(mutatePitch(60, m, always(0.99))).toBe(60);
    expect(mutatePitch(60, { ...m, level: 2 }, always(0))).toBe(62);       // level 2: scale only
    expect(mutatePitch(60, { ...m, level: 1 }, always(0))).toBe(72);       // level 1: octave only, up on a low draw
    expect(mutatePitch(60, m, always(0))).toBe(74);                        // level 3: both
    expect(mutateSample(7, { level: 2, factor: 1, rc: true }, always(0))).toBe((7 + 56) & 63);
    expect(mutateSample(7, { level: 1, factor: 1, rc: true }, always(0.99))).toBe(7);
  });

  it("applies dynamics from byte 3's three bits on every play", () => {
    const b = blankProject();
    put(b, 0, 60, { b3: 3 << 4, vel: 80, gate: 6 });                       // accents: velocity 0..+32
    expect(realise(rc(b), always(0.999))[0]!.notes[0]).toMatchObject({ velocity: 112, tick: 0 });
    b[N.notePatternOffset(0, 0) + 3] = 7 << 4;                             // accent velocity: -32..+64
    expect(realise(rc(b), always(0))[0]!.notes[0]!.velocity).toBe(48);
  });

  it("moves a drum hit only later, and counts a drum's frequency per visit in a chain", () => {
    const b = blankProject();
    b.set([0x44, 0x51], N.TAIL + 998);
    const d = N.drumPatternOffset(0, 0);
    b[d] = 100; b[d + 0x88] = 5;                                           // dragging: -1..+3 micro steps
    expect(realise(rc(b), always(0.999))[4]!.notes[0]!.tick).toBe(60);     // +3 of a 120-tick step
    expect(realise(rc(b), always(0))[4]!.notes[0]!.tick).toBe(0);
    b[d + 0x88] = 1 << 3;                                                  // every 2nd play
    b[N.CHAIN0 + 4 * 5] = 0; b[N.CHAIN0 + 4 * 5 + 1] = 1;                  // Drum 1 plays patterns 1 and 2 in turn
    const a = rc(b);
    // Each visit to pattern 1 is its first play again, so a step on every 2nd never sounds.
    for (let pass = 0; pass < 4; pass++) expect(realise(a, always(0), pass)[4]!.notes).toEqual([]);
  });
});

describe("the FX sequencer", () => {
  it("gives each step of a MIDI track on that engine its Master FX slot, and none without a note", () => {
    const b = blankProject();
    const midi = N.notePatternOffset(2, 0);
    b.fill(0xff, midi + N.LANE0, midi + N.LANE0 + N.NLANES * N.LANE);
    b[midi + N.SETT] = 3;
    // Engine row "FX sequencer": the mode on, no oscillator, the VA-drum bit (flags 0b0101).
    setStepDrummer(b, 0, { destination: 0, pad: (pad) => { pad[4] = 0b0101; } });
    // Lane 1 holds the pair's position: 16 = pad 26, 112 = random, 113 and up nothing.
    const step = (s: number, value: number, note = true): void => {
      if (note) put(b, s, 60, { t: 2 });
      b.fill(value, midi + N.LANE0 + s * 6, midi + N.LANE0 + s * 6 + 6);
    };
    step(0, 16); step(1, 112); step(2, 113); step(3, 48, false);
    const a = lay(b, { pattern: 1 });
    const track = a.tracks[2]!;
    expect(track.auto.filter((e) => e.target === "fxSeq" && e.tick < 480).map((e) => [e.tick, e.value])).toEqual([[0, 1], [120, 15], [240, 0]]);
    expect(track.auto.every((e) => !e.cc)).toBe(true);
    expect(track.notes.filter((n) => n.tick < 480)).toHaveLength(3);
    expect(a.warnings.join()).toContain("FX sequencer");
    expect(arrange(N.openProject(b)).tracks[2]!.auto.filter((e) => e.target === "fxSeq")).toEqual([]);
  });
});
