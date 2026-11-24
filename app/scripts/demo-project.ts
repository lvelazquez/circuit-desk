// A short demo project for reels and screenshots: drums, a bassline, chords and a lead in C minor,
// with a filter sweep. Synthetic (no factory content), so it can live in the open-source repo.
import { openProject, readDrumPattern, readNotePattern, writeDrumPattern, writeLane, writeNotePattern, writeSettings, type Project } from "@circuit-desk/ncs";
import { blankProject } from "../../packages/ncs/src/testing.ts";

const note = (p: Project, track: number, step: number, notes: readonly number[], gate = 6, velocity = 100): Project => {
  const m = readNotePattern(p, track, 0);
  notes.forEach((n, u) => { m.steps[step]!.units[u] = { on: true, note: n, gate, tie: false, micro: 0, velocity }; });
  return writeNotePattern(p, track, 0, m);
};

export function demoProject(): Uint8Array {
  let p = openProject(blankProject("Night Drive"));
  p = writeSettings(p, { tempo: 118, swing: 56, scale: { root: 0, type: 0 } });
  // Drums: kick on the beat, snare on 2 and 4, closed hats on the off-beats, a ghost snare.
  const drums: [number, number[], number][] = [[0, [0, 4, 8, 12, 14], 110], [1, [4, 12], 100], [2, [2, 6, 10, 14, 15], 70], [3, [11], 45]];
  for (const [d, steps, vel] of drums) {
    const m = readDrumPattern(p, d, 0);
    for (const s of steps) m.steps[s] = { ...m.steps[s]!, velocity: vel };
    p = writeDrumPattern(p, d, 0, m);
  }
  // Synth 1: a bassline (stored relative to the root, C).
  [[0, 36], [3, 36], [6, 39], [8, 41], [10, 43], [12, 36], [14, 34]].forEach(([s, n]) => { p = note(p, 0, s!, [n!], 4, 105); });
  // Synth 2: chords, one per bar half.
  p = note(p, 1, 0, [60, 63, 67], 30, 80);
  p = note(p, 1, 8, [58, 62, 65], 30, 80);
  // MIDI 1: a lead line.
  [[0, 72], [2, 75], [4, 79], [7, 77], [9, 75], [12, 74], [14, 70]].forEach(([s, n]) => { p = note(p, 2, s!, [n!], 3, 90); });
  // Synth 2 macro 5 (filter): a slow sweep up over the pattern.
  p = writeLane(p, 1, 0, 4, Array.from({ length: 192 }, (_, k) => (k < 96 && k % 6 === 0 ? 20 + Math.round(k * 1.1) : null)));
  return p.bytes;
}
