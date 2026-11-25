// What a project looks like in Live's Session view, laid out as the exported .als does it
// (packages/export als.ts), so a push lands on the same slots as the exported or play-along set:
// - one Live track per Circuit track, found by name ("Synth 1" … "Drum 4");
// - one row per scene of the first pass ("Scene 3", or "Current chains"), each clip the track's
//   whole chain for that scene; then one row per pattern ("Pattern 1" … "Pattern 8");
// - every clip loops over its length.
// Automation becomes clip envelopes where Producer Pal can write them: the level, pan and the two
// send lanes go to Live's mixer (volume, pan, send0, send1). Synth macros, drum knobs and MIDI 1/2
// knob lanes have no Live parameter Circuit Desk knows, so they are left out and reported.
import { sceneLabel, type Arrangement, type AutoEvent, type AutoTarget, type MidiNote } from "@circuit-desk/export";
import { clipLength, envelopeText, notesText, type EnvelopePoint } from "./notation.ts";

/** Clip colours by Circuit track (#RRGGBB; Live snaps them to its own palette). */
export const LIVE_TRACK_COLOURS = ["#B28CFF", "#B28CFF", "#5BC2E7", "#5BC2E7", "#FFA54C", "#FFA54C", "#FFA54C", "#FFA54C"] as const;

/** Live mixer targets for the Circuit's mix lanes, and how a 0–127 lane value becomes Live's raw value. */
export const MIXER_TARGETS: Partial<Record<AutoTarget, { target: string; value: (v: number) => number }>> = {
  // Assumed, not measured: Circuit level 127 = Live's 0 dB (raw 0.85), linear below it.
  level: { target: "volume", value: (v) => (v / 127) * 0.85 },
  // Circuit pan 64 = centre; Live's pan runs −1 … 1.
  pan: { target: "pan", value: (v) => Math.max(-1, Math.min(1, (v - 64) / 63)) },
  // Return A is the reverb and return B the delay, as Live's default set has them.
  reverb: { target: "send0", value: (v) => v / 127 },
  delay: { target: "send1", value: (v) => v / 127 },
};

export interface LiveClip {
  /** The Circuit track name, which is also the Live track it goes on. */
  track: string;
  /** 0-based Session row. */
  row: number;
  name: string;
  color: string;
  /** Length in ticks. */
  length: number;
  notes: MidiNote[];
  /** Live parameter (mixer name) → stepped envelope points. */
  envelopes: Record<string, EnvelopePoint[]>;
}

export interface LivePlan {
  tempo: number;
  ppq: number;
  /** Row names, top to bottom. */
  rows: string[];
  tracks: { name: string; color: string }[];
  /** Every track × row, including empty ones (an empty clip clears its slot). */
  clips: LiveClip[];
  /** What the push leaves out. */
  notes: string[];
}

/** What a clip is sent as: the arguments that decide its content, for comparing with the last push. */
export interface ClipContent { name: string; color: string; length: string; notes: string; envelopes: string }

export function clipContent(c: LiveClip, ppq: number): ClipContent {
  return {
    name: c.name, color: c.color, length: clipLength(c.length, ppq), notes: notesText(c.notes, ppq),
    envelopes: Object.entries(c.envelopes).map(([target, pts]) => `${target}: ${envelopeText(pts, ppq)}`).join("\n"),
  };
}

function inWindow<T extends { tick: number }>(all: readonly T[], from: number, length: number): T[] {
  return all.filter((x) => x.tick >= from && x.tick < from + length).map((x) => ({ ...x, tick: x.tick - from }));
}

function notesIn(notes: readonly MidiNote[], from: number, length: number): MidiNote[] {
  return inWindow(notes, from, length).map((n) => ({ ...n, dur: Math.min(n.dur, length - n.tick) }));
}

/** Mixer envelopes from a window of automation, with the value in force at the window's start. */
function envelopes(auto: readonly AutoEvent[], from: number, length: number, skipped: Set<string>): Record<string, EnvelopePoint[]> {
  const out: Record<string, EnvelopePoint[]> = {};
  const before = new Map<string, AutoEvent>();
  for (const e of auto) {
    const m = MIXER_TARGETS[e.target];
    if (!m) { skipped.add(e.target === "macro" ? "synth macros" : e.target === "ownCode" ? "own-synth values" : "drum knobs"); continue; }
    if (e.tick < from) { const b = before.get(m.target); if (!b || e.tick >= b.tick) before.set(m.target, e); continue; }
    if (e.tick >= from + length) continue;
    (out[m.target] ??= []).push({ tick: e.tick - from, value: m.value(e.value) });
  }
  for (const [target, e] of before) {
    const pts = (out[target] ??= []);
    if (!pts.some((p) => p.tick === 0)) pts.unshift({ tick: 0, value: MIXER_TARGETS[e.target]!.value(e.value) });
  }
  return out;
}

/** The Session layout of an arrangement (made with the Live target's channels and kit keys). */
export function livePlan(a: Arrangement): LivePlan {
  const firstPass = a.scenes.slice(0, a.scenes.length / a.repeats);
  const rows = [...firstPass.map((s) => sceneLabel(s.scene)), ...Array.from({ length: 8 }, (_, k) => `Pattern ${k + 1}`)];
  const skipped = new Set<string>();
  const clips: LiveClip[] = [];
  a.tracks.forEach((t, i) => {
    const color = LIVE_TRACK_COLOURS[i] ?? LIVE_TRACK_COLOURS[0];
    firstPass.forEach((s, row) => clips.push({
      track: t.name, row, name: `${t.name} · ${sceneLabel(s.scene)}`, color, length: s.length,
      notes: notesIn(t.notes, s.tick, s.length), envelopes: envelopes(t.auto, s.tick, s.length, skipped),
    }));
    t.patterns.forEach((p, n) => clips.push({
      track: t.name, row: firstPass.length + n, name: `${t.name} · ${n + 1}`, color, length: p.length,
      notes: p.notes, envelopes: envelopes(p.auto, 0, p.length, skipped),
    }));
    if (t.ccs.length || t.patterns.some((p) => p.ccs.length)) skipped.add("MIDI 1/2 knob lanes (MIDI CC)");
  });
  const notes = skipped.size ? [`automation left out of the Live clips (no Live parameter for it): ${[...skipped].sort().join(", ")}`] : [];
  return {
    tempo: a.bpm, ppq: a.ppq, rows,
    tracks: a.tracks.map((t, i) => ({ name: t.name, color: LIVE_TRACK_COLOURS[i] ?? LIVE_TRACK_COLOURS[0] })),
    clips, notes,
  };
}
