// What the CIRCUIT-HACKS firmware does with its stored sequencer features while playing, used only
// when `arrange` is given `hacks: true`. The storage is read by packages/ncs hacks.ts. The rules
// follow the builders of circuit-hacks-rc (MIT, (c) 2026 Ghillermo; paths below are theirs) as the
// newest builds apply them; none of it is checked on a device by us.
//
// - Frequency: the step sounds on the last of every n plays of its pattern, counted from Play
//   (tools/stepmod.py use_passcount, c_rfmask; drums: tools/drumpat.py use_patpass).
// - Random-mutate: chances are in sixteenths, units × the track's factor (tools/mutate39.py
//   c_mgroll, c_mglv, c_mgmut with use_mut3; drums: drumpat.py c_dqmut).
// - Dynamics: 4 units × factor (mutate39.py c_mgdv with use_dyn4 / use_acc64; stepmod.py
//   c_rfnote; micro steps: c_rfmask; drums' rollers and moves: drumpat.py use_roll2 / use_dyn4).
// - Arpeggiator: tools/arp.py c_arplay, c_arord, c_armo (use_rate, use_gatecap, use_pressord,
//   use_mutarp, use_mods). The input (live) arpeggio is not modelled.
// - Chains of pattern groups: tools/patchain.py use_groups (c_pcstep), tools/scrules.py.
//
// Assumptions: a mutated note that would land on a key already sounding keeps the step's note (the
// firmware does the same); a tied unit is not mutated or moved (units that continue a tie are not
// told apart); an arpeggio ends with its pattern's play; a custom scale (cscale.py) is not read, so
// mutation uses the project's scale type.
import * as N from "@circuit-desk/ncs";
import type { MidiNote } from "./arrange.ts";

export interface Chance {
  /** The step's level (mutate) or kind (dynamics). */
  level: number;
  factor: number;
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

/** A note (as stored, 0–127) through a mutate level: mutate39.py c_mgmut and c_mutscale. */
export function mutatePitch(note: number, m: MutateFx, rng: () => number): number {
  if (!m.level || roll(rng, 16) >= mutateUnits(m.level) * m.factor) return note;
  if (m.level <= 3) {
    const degree = mod(note - m.root, 12), others = m.scale.filter((d) => d !== degree);
    if (!others.length) return note;
    let out = note - degree + others[roll(rng, others.length)]!;
    if (out < 0) out += 12;
    return out > 127 ? out - 12 : out;
  }
  const down = m.level >= 6 && rng() >= 0.5;
  if (down) return note - 12 < 0 ? note + 12 : note - 12;
  return note + 12 > 127 ? note - 12 : note + 12;
}

/** A drum's sample (0–63) through a mutate level: beside it in its row of 8, or another row. */
export function mutateSample(sample: number, m: Chance, rng: () => number): number {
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

  /** The frequency test of a step placed as the `play`th play of `pattern`. */
  sounds(frequency: number, pattern: number, play: number): boolean {
    return frequency <= 1 || frequencyPlays(frequency, this.pass * (this.plays.get(pattern) ?? 0) + play);
  }

  /** The notes (usually one; none, or a drum's roller too) a note with `fx` gives on this pass. */
  apply(n: MidiNote): MidiNote[] {
    const fx = n.fx;
    if (!fx) return [n];
    if (!this.sounds(fx.frequency, fx.pattern, fx.play)) return [];
    return fx.drum ? this.drum(n, fx, fx.drum) : [this.note(n, fx)];
  }

  private note(n: MidiNote, fx: NoteFx): MidiNote {
    const out = { ...n };
    if (fx.mutate && !fx.tied) out.pitch = mutatePitch(n.pitch - fx.mutate.root, fx.mutate, this.rng) + fx.mutate.root;
    if (out.pitch > 127) out.pitch = n.pitch;
    if (out.pitch !== n.pitch) out.fx = { ...fx, original: n.pitch };
    const d = fx.dynamics;
    if (d && roll(this.rng, 16) < 4 * d.factor) {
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
    if (shift && !fx.tied) {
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
    if (d && roll(this.rng, 16) < 4 * d.factor) {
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
  at: { stepTicks: number; first: number; last: number; root: number; scale: readonly number[]; drumSample: number },
): PatternFx {
  const settings = N.readMutateSettings(project, t);
  const kind = N.readPlayOrder(project, t, index);
  const drumMods = t >= 4 ? N.readDrumStepMods(project, t - 4, index) : null;
  const arp = t < 4 ? N.readArpeggiator(project, t, index) : null;
  const { factor } = settings;
  const steps: PatternFx["steps"] = [];
  for (let s = at.first; s <= at.last; s++) {
    const base = { pattern: index, stepTicks: at.stepTicks };
    if (t < 4) {
      const st = (pattern as N.NotePattern).steps[s];
      if (!st) { steps.push({ notes: [] }); continue; }
      const m = N.noteStepMod(st.byte2, st.byte3);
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
            frequency: m.frequency, ...(m.mutate ? { mutate: { level: m.mutate, factor } } : {}), ...(probability < 7 ? { prob: probability } : {}),
          },
        });
        continue;
      }
      const any = m.frequency > 1 || m.mutate || m.dynamics || m.microMoves;
      steps.push({
        notes: on.filter((x) => x.u.note + at.root <= 127).map(({ u, unit }) => any ? {
          ...base, frequency: m.frequency, gate: u.gate, tied: u.tie,
          ...(m.mutate ? { mutate: { level: m.mutate, factor, root: at.root, scale: at.scale } } : {}),
          ...(m.dynamics ? { dynamics: { level: m.dynamics, factor } } : {}),
          ...(m.microMoves ? { shift: { factor, micro: u.micro, unit } } : {}),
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
          ...(m?.mutate ? { mutate: { level: m.mutate, factor, root: 0, scale: [] } } : {}),
          ...(m?.dynamics ? { dynamics: { level: m.dynamics, factor } } : {}),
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
