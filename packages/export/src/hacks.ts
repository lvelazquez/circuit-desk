// What the CIRCUIT-HACKS firmware does with its stored sequencer features while playing, used only
// when `arrange` is given `hacks: true`. The storage is read by packages/ncs hacks.ts. The rules
// follow the builders of circuit-hacks-rc (MIT, (c) 2026 Ghillermo; paths below are theirs) as the
// newest builds apply them; none of it is checked on a device by us. With `rc`, random-mutate,
// dynamics and the drums' frequency follow the published release candidates (RC4 – RC4.16) instead:
// tools/mutate39.py c_mutnote and CHANCE (:50-51), stepmod.py c_rfmask / c_rfnote with DYN2 (:94),
// drumpat.py c_dqplay without use_mut2 / use_patpass.
//
// - Frequency: the step sounds on the last of every n plays of its pattern, counted from Play
//   (tools/stepmod.py use_passcount, c_rfmask; drums: tools/drumpat.py use_patpass).
// - Random-mutate: chances are in sixteenths, units × the track's factor (tools/mutate39.py
//   c_mgroll, c_mglv, c_mgmut with use_mut3; drums: drumpat.py c_dqmut).
// - Dynamics: 4 units × factor (mutate39.py c_mgdv with use_dyn4 / use_acc64; stepmod.py
//   c_rfnote; micro steps: c_rfmask; drums' rollers and moves: drumpat.py use_roll2 / use_dyn4).
// - Arpeggiator: tools/arp.py c_arplay, c_arord, c_armo (use_rate, use_gatecap, use_pressord,
//   use_mutarp, use_mods). The input (live) arpeggio is not modelled.
// - Chains of pattern groups: tools/patchain.py use_groups (c_pcstep), tools/scrules.py. The RC
//   builds' per-pattern rules: c_pcstep / c_pcend without it.
// - Extra lanes: tools/xlanes.py c_xlpl (:531-568), values as vcf21.py c_vfromu (:3008-3013).
// - Step-drummer: tools/sdpv.py with use_v4 (c_pvfx, c_pvoff1 / 2, c_pvk, c_pvdeg, c_pvap), the
//   destinations of tools/vcf21.py:90, its lanes not played as knobs (c_vplay, c_pvap).
//
// Assumptions: a mutated note that would land on a key already sounding keeps the step's note (the
// firmware does the same); a tied unit is not mutated or moved (units that continue a tie are not
// told apart); an arpeggio ends with its pattern's play; a custom scale (cscale.py) is not read, so
// mutation uses the project's scale type.
// The step-drummer's offsets are applied where a step with notes starts, and moved notes are moved
// before a mutation rather than after it. An extra lane of one of the 8 knob lanes' codes is not
// played (the stock lane is), nor is a step's pair when auto-release marked the step. A chain of
// rules starts from the chain's first pattern each time it comes round.
import * as N from "@circuit-desk/ncs";
import * as P from "@circuit-desk/patch";
import type { AutoEvent, MidiCc, MidiNote } from "./arrange.ts";

export interface Chance {
  /** The step's level (mutate) or kind (dynamics). */
  level: number;
  factor: number;
  /** The level is read as the RC4 builds read it (no factor there). */
  rc?: true;
}

export interface MutateFx extends Chance {
  /** The project's scale root, and its degrees in semitones above it. */
  root: number;
  scale: readonly number[];
}

/** What can change a note on each pass. */
export interface NoteFx {
  /** 0–7. */
  pattern: number;
  /** Unswung tick where the note's step starts; set when the step is placed in time. */
  step: number;
  /** Which of this pattern's plays on its track (0-based) in one pass of the arrangement. */
  play: number;
  stepTicks: number;
  frequency: number;
  mutate?: MutateFx;
  dynamics?: Chance;
  /** RC4 drums: `play` counts from the start of this visit to the pattern, not over the passes. */
  visit?: true;
  /** Set on a note a pass has mutated: the step's own pitch. */
  original?: number;
  /** Note tracks: the unit's length (micro steps) and tie, for the length dynamics. */
  gate?: number;
  tied?: boolean;
  /** Note tracks: the unit may start up to two micro steps off its own. */
  shift?: { factor: number; micro: number; unit: number };
  /** Drums: the step's hits may move together; `hits` is a mask of its micro steps. */
  move?: { factor: number; micro: number; hits: number };
  /** Drums: the micro step of this hit, and the sample it plays unless mutated. */
  drum?: { micro: number; sample: number };
}

/** A step whose notes the arpeggiator takes over. */
export interface ArpStep {
  /** The chord in the order of the step's units; pitches as stored (before the scale root). */
  chord: { note: number; velocity: number; gate: number }[];
  /** The micro step it starts on, and how many micro steps it runs. */
  micro: number;
  length: number;
  stepTicks: number;
  /** Ticks of an arpeggio step. */
  arpTicks: number;
  arp: N.Arpeggiator;
  root: number;
  scale: readonly number[];
  mutate?: Chance;
  frequency: number;
  prob?: number;
}

/** An arpeggiated step placed in time. */
export interface PlacedArp extends ArpStep {
  /** Unswung tick where its step starts, and where its pattern's play ends. */
  tick: number;
  end: number;
  pattern: number;
  play: number;
  /** A forward stand-in for a random-direction play (see MidiNote). */
  rnd?: true;
}

const roll = (rng: () => number, n: number): number => Math.min(n - 1, Math.floor(rng() * n));
const mod = (v: number, m: number): number => ((v % m) + m) % m;

/** Whether the step plays on this pass: `count` is how often its pattern has played before. */
export function frequencyPlays(frequency: number, count: number): boolean {
  return count % frequency === frequency - 1;
}

/** The units (of 16, times the factor) of a mutate level (mutate39.py c_mglv, use_mut3). */
function mutateUnits(level: number): number {
  return level <= 3 ? 1 << (level - 1) : (level & 1) + 1;
}

/** RC4's chances in sixteenths by level (mutate39.py:50-51): a scale note, then an octave. Drums: beside in the row, another row (drumpat.py MUT). */
const RC_NOTE_CHANCE = [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [0, 2], [4, 0], [8, 4]] as const;
const RC_DRUM_CHANCE = [[0, 0], [4, 0], [0, 4], [2, 2]] as const;
/** RC4's dynamics by level: micro steps low / high, velocity low / high (stepmod.py:94, DYN2). */
const RC_DYNAMICS = [[0, 0, 0, 0], [-2, 2, 0, 0], [-2, 2, 0, 32], [0, 0, 0, 32], [-1, 3, 0, 32], [-1, 3, 0, 0], [0, 0, -32, 32], [0, 0, -32, 64]] as const;
const between = (rng: () => number, lo: number, hi: number): number => lo + roll(rng, hi - lo + 1);
const clamped = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function anotherInScale(note: number, m: MutateFx, rng: () => number): number {
  const degree = mod(note - m.root, 12), others = m.scale.filter((d) => d !== degree);
  if (!others.length) return note;
  let out = note - degree + others[roll(rng, others.length)]!;
  if (out < 0) out += 12;
  return out > 127 ? out - 12 : out;
}

/** A note (as stored, 0–127) through a mutate level: mutate39.py c_mgmut (RC4: c_mutnote) and c_mutscale. */
export function mutatePitch(note: number, m: MutateFx, rng: () => number): number {
  if (m.rc) {
    const [scale, octave] = RC_NOTE_CHANCE[m.level & 7]!;
    let out = scale && roll(rng, 16) < scale ? anotherInScale(note, m, rng) : note;
    if (octave && roll(rng, 16) < octave) {
      if (rng() < 0.5) out = out + 12 > 127 ? out - 12 : out + 12;
      else out = out - 12 < 0 ? out + 12 : out - 12;
    }
    return out;
  }
  if (!m.level || roll(rng, 16) >= mutateUnits(m.level) * m.factor) return note;
  if (m.level <= 3) return anotherInScale(note, m, rng);
  const down = m.level >= 6 && rng() >= 0.5;
  if (down) return note - 12 < 0 ? note + 12 : note - 12;
  return note + 12 > 127 ? note - 12 : note + 12;
}

/** A drum's sample (0–63) through a mutate level: beside it in its row of 8, or another row. */
export function mutateSample(sample: number, m: Chance, rng: () => number): number {
  if (m.rc) {
    const [beside, row] = RC_DRUM_CHANCE[m.level & 3]!;
    let out = beside && roll(rng, 16) < beside ? (sample & ~7) | ((sample + (rng() < 0.5 ? 1 : 7)) & 7) : sample;
    if (row && roll(rng, 16) < row) out = (out + (rng() < 0.5 ? 56 : 8)) & 63;
    return out;
  }
  if (!m.level || roll(rng, 16) >= mutateUnits(m.level) * m.factor) return sample;
  if (m.level <= 3) return (sample & ~7) | ((sample + (rng() < 0.5 ? 1 : 7)) & 7);
  return (sample + (m.level >= 6 && rng() >= 0.5 ? 56 : 8)) & 63;
}

/** One pass's shared draws: a step's movement is drawn once for all its notes. */
export class FxPass {
  private readonly moves = new Map<number, number[] | null>();
  private readonly drumMoves = new Map<number, number>();
  private readonly rng: () => number;
  private readonly pass: number;
  private readonly plays: ReadonlyMap<number, number>;

  /** `plays`: how many times each pattern plays in one pass of the arrangement, for this track. */
  constructor(rng: () => number, pass: number, plays: ReadonlyMap<number, number>) {
    this.rng = rng;
    this.pass = pass;
    this.plays = plays;
  }

  /** The frequency test of a step placed as the `play`th play of `pattern` (`visit`: of this visit to it). */
  sounds(frequency: number, pattern: number, play: number, visit = false): boolean {
    return frequency <= 1 || frequencyPlays(frequency, (visit ? 0 : this.pass * (this.plays.get(pattern) ?? 0)) + play);
  }

  /** The notes (usually one; none, or a drum's roller too) a note with `fx` gives on this pass. */
  apply(n: MidiNote): MidiNote[] {
    const fx = n.fx;
    if (!fx) return [n];
    if (!this.sounds(fx.frequency, fx.pattern, fx.play, fx.visit)) return [];
    return fx.drum ? this.drum(n, fx, fx.drum) : [this.note(n, fx)];
  }

  private note(n: MidiNote, fx: NoteFx): MidiNote {
    const out = { ...n };
    if (fx.mutate && !fx.tied) out.pitch = mutatePitch(n.pitch - fx.mutate.root, fx.mutate, this.rng) + fx.mutate.root;
    if (out.pitch > 127) out.pitch = n.pitch;
    if (out.pitch !== n.pitch) out.fx = { ...fx, original: n.pitch };
    const d = fx.dynamics;
    if (d?.rc) {
      // RC4: on every play; the velocity, and the length moved by whole micro steps (c_rfnote).
      const [mlo, mhi, vlo, vhi] = RC_DYNAMICS[d.level & 7]!;
      out.velocity = clamped(n.velocity + between(this.rng, vlo, vhi), 1, 127);
      if (mhi > mlo && !fx.tied && fx.gate !== undefined) out.dur = Math.max(1, Math.round((clamped(fx.gate + between(this.rng, mlo, mhi), 1, 96) * fx.stepTicks) / 6));
    } else if (d && roll(this.rng, 16) < 4 * d.factor) {
      const dv = d.level === 1 ? roll(this.rng, 33) - 32 : d.level === 2 ? roll(this.rng, 65) : 0;
      out.velocity = Math.min(127, Math.max(1, n.velocity + dv));
      if (d.level !== 1 && !fx.tied && fx.gate !== undefined) {
        // In 64ths of the gate: -32 = half, +32 = double. An accent shortens as it gets louder.
        const s = d.level === 3 ? roll(this.rng, 65) - 32 : Math.floor(-dv / 2);
        const gate = fx.gate + (s >= 0 ? (fx.gate * s) >> 5 : (fx.gate * s + 63) >> 6);
        out.dur = Math.max(1, Math.round((Math.min(96, Math.max(1, gate)) * fx.stepTicks) / 6));
      }
    }
    const shift = fx.shift;
    if (shift && d?.rc) {
      // RC4: each unit draws its own offset in the level's range, tied or not (c_rfmask).
      const [mlo, mhi] = RC_DYNAMICS[d.level & 7]!;
      let draws = this.moves.get(fx.step);
      if (!draws) this.moves.set(fx.step, (draws = Array.from({ length: 6 }, () => roll(this.rng, 16))));
      const to = clamped(shift.micro + mlo + (draws[shift.unit]! % (mhi - mlo + 1)), 0, 5);
      out.tick = n.tick + Math.round((to * fx.stepTicks) / 6) - Math.round((shift.micro * fx.stepTicks) / 6);
    } else if (shift && !fx.tied) {
      let offsets = this.moves.get(fx.step);
      if (offsets === undefined) {
        offsets = roll(this.rng, 8) < 2 * shift.factor ? Array.from({ length: 6 }, () => (roll(this.rng, 16) % 5) - 2) : null;
        this.moves.set(fx.step, offsets);
      }
      if (offsets) {
        const to = Math.min(5, Math.max(0, shift.micro + offsets[shift.unit]!));
        out.tick = n.tick + Math.round((to * fx.stepTicks) / 6) - Math.round((shift.micro * fx.stepTicks) / 6);
      }
    }
    return out;
  }

  private drum(n: MidiNote, fx: NoteFx, drum: NonNullable<NoteFx["drum"]>): MidiNote[] {
    const out = { ...n };
    const at = (micro: number): number => Math.round((micro * fx.stepTicks) / 6);
    let micro = drum.micro;
    const move = fx.move;
    if (move) {
      let by = this.drumMoves.get(fx.step);
      if (by === undefined) {
        by = 0;
        if (roll(this.rng, 16) < 4 * move.factor) {
          const k = 1 + roll(this.rng, 2), earlierFirst = this.rng() >= 0.5;
          const earlier = ((move.hits >> k) << k) === move.hits, later = move.hits << k <= 0x3f;
          by = earlierFirst ? (earlier ? -k : later ? k : 0) : later ? k : earlier ? -k : 0;
        }
        this.drumMoves.set(fx.step, by);
      }
      micro += by;
      out.tick = n.tick + at(micro) - at(drum.micro);
    }
    let repeats: number[] = [];
    const d = fx.dynamics;
    if (d?.rc) {
      // RC4: on every play; the velocity, and a hit only ever later in its step (drumpat.py c_dqplay).
      const [mlo, mhi, vlo, vhi] = RC_DYNAMICS[d.level & 7]!;
      out.velocity = clamped(n.velocity + between(this.rng, vlo, vhi), 1, 127);
      const later = between(this.rng, mlo, mhi);
      if (later > 0) {
        const to = Math.min(5, micro + later);
        out.tick += at(to) - at(micro);
        micro = to;
      }
    } else if (d && roll(this.rng, 16) < 4 * d.factor) {
      const high = d.level === 2;
      if (!high) repeats = this.rng() < 0.5 ? [3] : [2, 5];
      out.velocity = Math.min(127, Math.max(1, n.velocity + (high ? roll(this.rng, 65) : roll(this.rng, 33) - 32)));
    }
    if (fx.mutate) {
      const sample = mutateSample(drum.sample, fx.mutate, this.rng);
      if (sample !== drum.sample) out.sample = sample;
    }
    return [out, ...repeats.filter((r) => micro + r <= 5).map((r) => ({ ...out, tick: out.tick + at(micro + r) - at(micro) }))];
  }
}

/** The place in the chord of each note in turn: arp.py c_arord, and c_armo with the modifiers. */
class ArpWalk {
  octave = 0;
  groove = 6;
  private k = 0;
  private group = 0;
  private place = 0;
  private repeat = false;
  private phase = 0;
  private first = false;
  private iterated = false;
  private extra = 0;
  private octaveAt = 0;
  private octaveCount = 0;
  private last = 0;
  private position = 0;
  private readonly n: number;
  private readonly arp: N.Arpeggiator;
  private readonly rng: (() => number) | null;

  constructor(n: number, arp: N.Arpeggiator, rng: (() => number) | null) {
    this.n = n;
    this.arp = arp;
    this.rng = rng;
  }

  private ordered(): number {
    const n = this.n, k = this.k, order = this.arp.order;
    let at: number;
    if (order === "fractal") {
      if (this.group >= n) { this.group = 0; this.place = 0; }
      if (this.place > this.group) this.place = 0;
      at = this.place;
      if (++this.place > this.group) { this.place = 0; if (++this.group >= n) this.group = 0; }
    } else if (order === "random" && this.rng) at = roll(this.rng, n);
    else if (order === "pingpong") {
      const i = n > 1 ? k % (2 * n - 2) : 0;
      at = i < n ? i : 2 * n - 2 - i;
    } else if (order === "down") at = n - 1 - (k % n);
    else if (order === "deconstructed") {
      const i = k % n, half = (n + 1) >> 1;
      at = i < half ? 2 * i : 2 * (i - half) + 1;
    } else at = k % n;
    this.k = (k + 1) % 120;
    return at;
  }

  next(): number {
    const { arp, n } = this;
    const modified = arp.spread || arp.octaveEvery || arp.groove || arp.reset;
    if (!modified) return this.ordered();
    const spread = arp.spread + 1;
    const octaveOn = (): void => { this.octaveAt = (this.octaveAt + 1) % spread; };
    let at = this.last;
    const again = this.repeat;
    this.repeat = false;
    if (!again) {
      at = this.last = this.ordered();
      if (arp.octaveEvery === 0 && this.iterated) { this.iterated = false; octaveOn(); }
      const iteration = arp.order === "pingpong" ? (n > 1 ? 2 * n - 2 : n) : arp.order === "fractal" ? (n * (n + 1)) / 2 : n;
      const after = [0, 1, 3, 5][arp.reset]!;
      if (this.first && after) {
        if (++this.extra >= after) {
          this.k = this.group = this.place = this.position = this.extra = 0;
          this.first = false;
          this.iterated = true;
        }
      } else {
        this.first = false;
        if (++this.position >= iteration) {
          this.position = this.extra = 0;
          if (after) this.first = true;
          else this.iterated = true;
        }
      }
      if (arp.groove === 3) this.repeat = true;
    }
    if (this.octaveAt >= spread) this.octaveAt = 0;
    const octaves = [[0], [0, 1], [-1, 0, 1], [-1, 0, 1, 2]][arp.spread]!;
    this.octave = 12 * octaves[arp.order === "down" ? spread - this.octaveAt - 1 : this.octaveAt]!;
    if (arp.octaveEvery && ++this.octaveCount >= [0, 1, 3, 4][arp.octaveEvery]!) { octaveOn(); this.octaveCount = 0; }
    this.groove = [[6, 6], [6, 9], [8, 4], [6, 6]][arp.groove]![this.phase]!;
    this.phase ^= 1;
    return at;
  }
}

/**
 * The notes of arpeggiated steps, unswung. Each runs for its length, until the next one starts or
 * its pattern's play ends. `rng` null: the stand-in for files (no mutation, a random order upwards).
 */
export function arpNotes(arps: readonly PlacedArp[], rng: (() => number) | null): MidiNote[] {
  const sorted = [...arps].sort((a, b) => a.tick - b.tick);
  const out: MidiNote[] = [];
  const startOf = (a: PlacedArp): number => a.tick + (a.micro * a.stepTicks) / 6;
  sorted.forEach((a, i) => {
    const microTicks = a.stepTicks / 6, start = startOf(a), next = sorted[i + 1];
    const stop = Math.min(start + a.length * microTicks, a.end, next ? startOf(next) : Number.POSITIVE_INFINITY);
    const walk = new ArpWalk(a.chord.length, a.arp, rng);
    for (let t = 0; a.chord.length && start + t < stop; t += (a.arpTicks * walk.groove) / 6) {
      const unit = a.chord[walk.next()]!;
      let note = unit.note;
      if (rng && a.mutate) note = mutatePitch(note, { ...a.mutate, root: a.root, scale: a.scale }, rng);
      note += walk.octave;
      while (note < 0) note += 12;
      while (note > 127) note -= 12;
      if (note + a.root > 127) continue;
      const left = Math.max(1, Math.min(unit.gate || 6, a.length - Math.floor(t / microTicks)));
      out.push({
        tick: Math.round(start + t), dur: Math.max(1, Math.round(Math.min(left * microTicks, a.arpTicks))),
        pitch: note + a.root, velocity: unit.velocity, arp: true,
      });
    }
  });
  return out;
}

/** What the arrangement needs to know about one pattern's mods. */
export interface PatternFx {
  /** Absolute steps (0–31) in play order, or null for the stock's direction. */
  order: number[] | null;
  /** Per step from the pattern's first: the mods of each of the step's notes, and an arpeggio. */
  steps: { notes: (Omit<NoteFx, "step" | "play"> | null)[]; arp?: ArpStep }[];
}

/**
 * The mods of one pattern of track `t` (0–7). `stepTicks` and `first` / `last` are the pattern's;
 * `root` and `scale` the project's; `drumSample` the sample a drum track plays without a flip.
 * `steps[k].notes` lines up with the notes `patternSteps` gives for the same step.
 */
export function patternFx(
  project: N.Project, t: number, index: number, pattern: N.NotePattern | N.DrumPattern,
  at: { stepTicks: number; first: number; last: number; root: number; scale: readonly number[]; drumSample: number; rc?: boolean },
): PatternFx {
  // RC4 has no mutate factor and no drum micro-step switch (they came with the redesign, use_mut2).
  const rc = at.rc ? { rc: true as const } : {};
  const settings = at.rc ? { factor: 1, drumMicroMoves: false } : N.readMutateSettings(project, t);
  const kind = N.readPlayOrder(project, t, index);
  const drumBytes = t >= 4 && at.rc ? N.readDrumStepBytes(project, t - 4, index) : null;
  const drumMods = t < 4 ? null : !at.rc ? N.readDrumStepMods(project, t - 4, index)
    : drumBytes && Array.from(drumBytes, (v) => ({ ...N.rcDrumStepMod(v), microMoves: false }));
  const arp = t < 4 ? N.readArpeggiator(project, t, index) : null;
  const { factor } = settings;
  const steps: PatternFx["steps"] = [];
  for (let s = at.first; s <= at.last; s++) {
    const base = { pattern: index, stepTicks: at.stepTicks };
    if (t < 4) {
      const st = (pattern as N.NotePattern).steps[s];
      if (!st) { steps.push({ notes: [] }); continue; }
      const m = at.rc ? { ...N.rcNoteStepMod(st.byte2, st.byte3), microMoves: false } : N.noteStepMod(st.byte2, st.byte3);
      // RC4: a dynamics level with a micro-step range also moves the units' starts.
      const rcMoves = !!at.rc && RC_DYNAMICS[m.dynamics]![1] > RC_DYNAMICS[m.dynamics]![0];
      const on = st.units.map((u, unit) => ({ u, unit })).filter((x) => x.u.on);
      const probability = st.probability & 7;
      if (arp && on.length >= 2) {
        const chord: ArpStep["chord"] = [];
        for (const { u } of on) {
          const value = { note: u.note, velocity: Math.max(1, u.velocity & 127), gate: u.gate };
          const same = chord.findIndex((c) => c.note === u.note);
          if (same < 0) chord.push(value); else chord[same] = value;
        }
        steps.push({
          notes: [],
          arp: {
            chord, micro: Math.min(...on.map((x) => x.u.micro)), length: Math.max(1, ...on.map((x) => x.u.gate)), stepTicks: at.stepTicks,
            arpTicks: arp.rate === null ? at.stepTicks : N.SYNC_RATE_TICKS[arp.rate]!, arp, root: at.root, scale: at.scale,
            frequency: m.frequency, ...(m.mutate ? { mutate: { level: m.mutate, factor, ...rc } } : {}), ...(probability < 7 ? { prob: probability } : {}),
          },
        });
        continue;
      }
      const any = m.frequency > 1 || m.mutate || m.dynamics || m.microMoves;
      steps.push({
        notes: on.filter((x) => x.u.note + at.root <= 127).map(({ u, unit }) => any ? {
          ...base, frequency: m.frequency, gate: u.gate, tied: u.tie,
          ...(m.mutate ? { mutate: { level: m.mutate, factor, root: at.root, scale: at.scale, ...rc } } : {}),
          ...(m.dynamics ? { dynamics: { level: m.dynamics, factor, ...rc } } : {}),
          ...(m.microMoves || rcMoves ? { shift: { factor, micro: u.micro, unit } } : {}),
        } : null),
      });
    } else {
      const st = (pattern as N.DrumPattern).steps[s];
      if (!st || st.velocity === 0) { steps.push({ notes: [] }); continue; }
      const m = drumMods?.[s];
      const hits = st.microSteps & 63 || 1;
      const any = settings.drumMicroMoves || (m && (m.frequency > 1 || m.mutate || m.dynamics));
      const notes: (Omit<NoteFx, "step" | "play"> | null)[] = [];
      for (let micro = 0; micro < 6; micro++) {
        if (!((hits >> micro) & 1)) continue;
        notes.push(any ? {
          ...base, frequency: m?.frequency ?? 1, drum: { micro, sample: st.sampleFlip < 64 ? st.sampleFlip : at.drumSample },
          ...(m?.mutate ? { mutate: { level: m.mutate, factor, root: 0, scale: [], ...rc } } : {}),
          ...(m?.dynamics ? { dynamics: { level: m.dynamics, factor, ...rc } } : {}),
          ...(settings.drumMicroMoves ? { move: { factor, micro, hits } } : {}),
        } : null);
      }
      steps.push({ notes });
    }
  }
  const order = kind ? N.playOrderSteps(kind, at.first, at.last) : null;
  return { order: order?.length ? order : null, steps };
}

/** The patterns one pass through a chain of groups plays. */
export function chainPatterns(chain: NonNullable<N.GroupChain>): number[] {
  return chain.flatMap((g) => Array.from({ length: g.repeats }, () => Array.from({ length: g.end - g.start + 1 }, (_, k) => g.start + k)).flat());
}

/** A lane value 0–127 as the code's stored value: bipolar codes are centred on 64. */
export function ownStored(code: number, value: number): number {
  const q = P.OWN_PARAMS[code - 1]!;
  return Math.max(q.min, Math.min(q.max, q.min < 0 ? value - 64 : value));
}

/** The knob lanes' codes when the project's patch does not assign its own (tools/vcf21.py:147). */
const LANE_CODES: readonly number[] = [17, 8, 15, 3, 1, 2, 11, 9];

/** The code each of MIDI 1 / 2's 8 knob lanes drives with the project's own-synth record, if any. */
export function knobLaneCodes(patch: P.OwnPatch | null): readonly number[] {
  return patch?.page4.state === "ok" ? patch.page4.codes : LANE_CODES;
}

/**
 * One pattern's extra lanes as events of each step (from the pattern's first), at the step's start
 * and middle. Codes of the knob lanes (`stock`) are left to those.
 */
export function extraLaneSteps(
  lanes: readonly N.ExtraLane[], pattern: N.NotePattern,
  at: { first: number; last: number; stepTicks: number; stock: readonly number[] },
): (AutoEvent & { lane: number })[][] {
  const own = lanes.filter((l) => !at.stock.includes(l.code));
  return Array.from({ length: at.last - at.first + 1 }, (_, k) => {
    const s = at.first + k, out: (AutoEvent & { lane: number })[] = [];
    if ((pattern.steps[s]?.byte3 ?? 0) & 0x80) return out;
    for (let half = 0; half < 2; half++) {
      for (const l of own) {
        const v = l.values[s * 2 + half];
        if (v === undefined || v > 127) continue;
        out.push({ tick: (half * at.stepTicks) / 2, target: "ownCode", index: l.code, value: ownStored(l.code, v), lane: 100 + l.code });
      }
    }
    return out;
  });
}

/** The destinations of a step-drummer row, as codes (tools/vcf21.py:90); 0 and 1 are pitches. */
const SD_CODES: readonly (readonly number[])[] = [[17, 18, 27, 28], [27, 28], [19], [33], [31], [3], [20], [6]];

/** The offset a row's lane holds at a step: value − 64, or none (tools/sdpv.py use_v4, c_pvoff1). */
function rowOffset(pattern: N.NotePattern, lane: number, step: number): number {
  const v = pattern.lanes[lane]?.[step * 6] ?? 0xff;
  return v > 127 ? 0 : v - 64;
}

/** `note` moved `degrees` steps of the scale, as tools/sdpv.py c_pvdeg walks it. */
export function moveDegrees(note: number, degrees: number, root: number, scale: readonly number[]): number {
  let out = note;
  const by = Math.sign(degrees);
  for (let left = Math.abs(degrees); left > 0;) {
    out += by;
    if (out < 0 || out > 127) return out < 0 ? 0 : 127;
    if (scale.includes(mod(out - root, 12))) left--;
  }
  return out;
}

/** The notes of a pattern as the step-drummer's pitch-velocity switch moves them: one degree every 8 lane units. */
export function stepDrumNotes(pattern: N.NotePattern, root: number, scale: readonly number[]): N.NotePattern {
  return {
    ...pattern,
    steps: pattern.steps.map((st, s) => {
      const offset = rowOffset(pattern, 0, s);
      const degrees = Math.sign(offset) * ((Math.abs(offset) + 4) >> 3);
      return degrees ? { ...st, units: st.units.map((u) => (u.on ? { ...u, note: moveDegrees(u.note, degrees, root, scale) } : u)) } : st;
    }),
  };
}

/** FX sequencer positions above this play nothing (tools/vcf21.py use_fxseqrand: 7 values × 16; later betas add a mute). */
const FXSEQ_MAX = 112;

/** The FX sequencer's value of a stored lane byte: 0 nothing, 1–6 Master FX pads 26–31, 7 random (tools/vcf21.py:2082-2085). */
export function fxSeqValue(byte: number): number {
  return byte > FXSEQ_MAX ? 0 : (byte + 8) >> 4;
}

/** The step-drummer's offsets as events of each step (from the pattern's first) that has notes. */
export function stepDrumSteps(pattern: N.NotePattern, sd: N.StepDrummer, at: { first: number; last: number; stepTicks: number }): (AutoEvent & { lane: number })[][] {
  return Array.from({ length: at.last - at.first + 1 }, (_, k) => {
    const s = at.first + k, on = pattern.steps[s]?.units.filter((u) => u.on) ?? [];
    // The FX sequencer says something on every step: nothing (0) lets the effect before go.
    if (sd.fxSequencer) {
      const byte = pattern.lanes[0]?.[s * 6] ?? 0xff;
      const value = on.length ? fxSeqValue(byte) : 0;
      // A random step draws again on every step: the odd ones are marked (bit 3), so that one random
      // step after another is not taken for the same value held.
      return [{ tick: 0, target: "fxSeq" as const, value: value === 7 && s & 1 ? 15 : value, lane: 200 }];
    }
    if (!on.length) return [];
    const one = rowOffset(pattern, 0, s) + 64, two = sd.page2 === null ? 64 : rowOffset(pattern, 1, s) + 64;
    return [{ tick: Math.round((Math.min(...on.map((u) => u.micro)) * at.stepTicks) / 6), target: "ownStep" as const, value: one | (two << 8), lane: 200 }];
  });
}

/** What turning a track's step offsets into code values needs. */
export interface StepDrumPlay {
  drummer: N.StepDrummer;
  /** The patch's stored values of codes 1–34 (index code − 1). */
  codes: number[];
  /** The code each CC of a knob lane moves. */
  ccCodes: Record<number, number>;
  /** The track's automation before resolving, with the `ownStep` events. */
  events: AutoEvent[];
}

/**
 * Turns `ownStep` events into the values the own synth gets: each destination code at its value (the
 * patch's, then the lanes') plus the rows' offsets (tools/sdpv.py c_pvfx).
 */
export function resolveStepDrum(events: readonly AutoEvent[], ccs: readonly MidiCc[], sd: Omit<StepDrumPlay, "events">): AutoEvent[] {
  const { destination, page2, pitchVelocity } = sd.drummer;
  const rows = [pitchVelocity && destination < 2 ? null : destination, page2];
  const targets = [...new Set(rows.flatMap((d) => (d === null ? [] : SD_CODES[d]!)))];
  const base = [...sd.codes];
  const offsets = [0, 0];
  const value = (code: number): number => {
    let pitch = 0, single = 0, isPitch = false;
    rows.forEach((d, row) => {
      if (d === null || !SD_CODES[d]!.includes(code)) return;
      if (d < 2) { isPitch = true; pitch += offsets[row]!; } else single += offsets[row]!;
    });
    const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
    if (isPitch) {
      // Pitch in 1/128 semitone: 128 TUNE + FINE + 24 × offset.
      const tune = code < 27 ? 17 : 27, total = 128 * base[tune - 1]! + base[tune]! + 24 * pitch;
      const semis = clamp((total + 64) >> 7, -64, 63);
      return code === tune ? semis : clamp(total - semis * 128, -64, 63);
    }
    if (!targets.includes(code)) return base[code - 1]!;
    return clamp(base[code - 1]! + single, code === 3 ? -64 : 0, code === 3 ? 63 : code === 20 ? 100 : 127);
  };
  const sent = new Map(targets.map((c) => [c, base[c - 1]!]));
  const lanes = ccs.flatMap((c) => (sd.ccCodes[c.cc] ? [{ tick: c.tick, code: sd.ccCodes[c.cc]!, value: c.value }] : [])).sort((a, b) => a.tick - b.tick);
  const sorted = [...events].sort((a, b) => a.tick - b.tick);
  const out: AutoEvent[] = [];
  let i = 0, j = 0;
  while (i < sorted.length || j < lanes.length) {
    const tick = Math.min(sorted[i]?.tick ?? Infinity, lanes[j]?.tick ?? Infinity);
    /** Codes the engine has just been given without the offsets. */
    const overwritten = new Set<number>();
    for (; lanes[j]?.tick === tick; j++) {
      const c = lanes[j]!;
      base[c.code - 1] = ownStored(c.code, c.value);
      overwritten.add(c.code);
    }
    const written: number[] = [];
    for (; sorted[i]?.tick === tick; i++) {
      const e = sorted[i]!;
      if (e.target === "ownStep") { offsets[0] = (e.value & 127) - 64; offsets[1] = ((e.value >> 8) & 127) - 64; }
      else if (e.target === "ownCode") { base[e.index! - 1] = e.value; written.push(e.index!); }
      else out.push(e);
    }
    for (const code of written) if (!targets.includes(code)) out.push({ tick, target: "ownCode", index: code, value: base[code - 1]! });
    for (const code of targets) {
      const v = value(code);
      if (v === sent.get(code) && !written.includes(code) && !overwritten.has(code)) continue;
      sent.set(code, v);
      out.push({ tick, target: "ownCode", index: code, value: v });
    }
  }
  return out;
}

/**
 * The patterns one cycle of a track's chain plays under the RC builds' rules, from `first` until the
 * chain's end (tools/patchain.py c_pcstep / c_pcend). Cut at 64 patterns when rules never end it.
 */
export function ruleChain(rules: readonly (N.ChainRule | null)[], first: number, last: number): number[] {
  const out: number[] = [];
  let at = first, count = 0, back: number | null = null, toggled = 0;
  while (out.length < 64) {
    out.push(at);
    const rule = rules[at];
    if (!rule && (back === null ? at === last : !((toggled >> back) & 1))) break;
    if (rule) {
      if (count + 1 < rule.times) { count++; continue; }
      count = 0;
      back = at;
      const next: number = rule.c !== null && (toggled >> at) & 1 ? rule.c : rule.b;
      if (rule.c !== null) toggled ^= 1 << at;
      at = next;
    } else if (back !== null) { at = back; back = null; }
    else at = at === last ? first : (at + 1) & 7;
  }
  return out;
}
