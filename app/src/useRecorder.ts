// Records a MIDI input (Web MIDI) and the computer keyboard into the current note track's pattern
// while it plays. The take is kept here and written when recording stops, as one undoable edit:
// notes quantised to the step grid with micro-step offsets (packages/playback record.ts), and knob
// moves on CCs that map to automation lanes. The input is opened only once the user chooses it.
// Capture (Ableton Move style): while not recording, what is played is kept in a rolling buffer,
// and Capture turns its last phrase (up to 2 bars) into the track's next empty pattern.
import { useCallback, useEffect, useRef, useState } from "react";
import type { NoteTrackName, TrackName } from "@circuit-desk/core-service";
import { capture as capturePhrase, InputBuffer, mergeLanes, mergeTake, playedCcs, playedNotes, type MidiIn, type RecordMode, type StepNote, type TakeResult } from "@circuit-desk/playback";
import { call } from "./desk.ts";
import type { Status } from "./hooks.ts";
import { remember, remembered } from "./storage.ts";
import { TRACK_NAMES, isNoteTrack } from "./tracks.ts";
import type { PortInfo, Player } from "./usePlayer.ts";

const INPUT_KEY = "circuit-desk.midi-input";
const MODE_KEY = "circuit-desk.record-mode";

/** Note-ons, note-offs and CCs: what recording keeps (clock, sensing and SysEx never are). */
const kept = (b: readonly number[]): boolean => b.length >= 3 && [0x80, 0x90, 0xb0].includes((b[0] ?? 0) & 0xf0);
const isNoteOff = (b: readonly number[]): boolean => ((b[0] ?? 0) & 0xf0) === 0x80 || (((b[0] ?? 0) & 0xf0) === 0x90 && b[2] === 0);

interface Take {
  track: NoteTrackName;
  t: number;
  pattern: number;
  length: number;
  /** 1-based, as the service numbers steps. */
  firstStep: number;
  /** The take's clock: performance.now() `originTime` is `originPos` steps into the pattern. */
  originTime: number;
  originPos: number;
  msPerStep: number;
  /** Positions in steps from the first step, unwrapped. */
  events: MidiIn[];
  /** Notes played while the track was playing another pattern (a chain moved on). */
  outside: number;
}

export interface RecorderOptions {
  projectId: string | null;
  track: TrackName;
  /** The pattern on screen: Capture fills the next empty pattern after it. */
  pattern: number;
  /** BPM, for Capture's step grid. */
  tempo: number | null;
  /** A capture landed in `pattern`: show it. */
  onCaptured: (pattern: number) => void;
  /** The project's scale root: stored notes sound at stored + root. */
  root: number;
  player: Player;
  setStatus: (s: Status) => void;
  fail: (e: unknown) => void;
  bump: () => void;
}

const noteName = (n: number): string => `${["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"][n % 12]}${Math.floor(n / 12) - 1}`;

/** "; 2 notes did not fit (a step holds 6): step 3 G4, step 3 A4". */
function overflowText(r: TakeResult, firstStep: number): string {
  if (!r.overflow.length) return "";
  const list = r.overflow.slice(0, 4).map((o) => `step ${firstStep + o.step} ${noteName(o.note)}`).join(", ");
  return `; ${r.overflow.length} note${r.overflow.length > 1 ? "s" : ""} did not fit (a step holds 6): ${list}${r.overflow.length > 4 ? "…" : ""}`;
}

export function useRecorder(o: RecorderOptions) {
  const [inputs, setInputs] = useState<PortInfo[]>([]);
  const [inputId, setInputId] = useState<string>(remembered(INPUT_KEY) ?? "");
  const [mode, setModeState] = useState<RecordMode>(remembered(MODE_KEY) === "replace" ? "replace" : "overdub");
  const [armed, setArmed] = useState(false);
  /** What is being recorded, while a take runs. */
  const [recording, setRecording] = useState<{ track: NoteTrackName; pattern: number } | null>(null);
  const access = useRef<MIDIAccess | null>(null);
  const take = useRef<Take | null>(null);
  const buffer = useRef(new InputBuffer());
  const opts = useRef(o);
  opts.current = o;
  const modeRef = useRef(mode);
  modeRef.current = mode;

  useEffect(() => {
    if (!navigator.requestMIDIAccess) return;
    navigator.requestMIDIAccess({ sysex: false }).then((a) => {
      if (a.sysexEnabled) return;
      access.current = a;
      const list = (): void => setInputs(a.inputs ? [...a.inputs.values()].map((i) => ({ id: i.id, name: i.name ?? i.id })) : []);
      a.addEventListener?.("statechange", list);
      list();
    }, () => setInputs([]));
  }, []);

  /** A message played: into the running take, if any. */
  const feed = useCallback((bytes: readonly number[], at: number): void => {
    if (!kept(bytes)) return;
    const k = take.current;
    if (!k) { buffer.current.push({ at, bytes }); return; }
    const w = opts.current.player.where(at, k.t);
    if (!w || w.pattern !== k.pattern) {
      // A note-off still ends its note; anything else played over another pattern is left out.
      if (!isNoteOff(bytes)) { if (((bytes[0] ?? 0) & 0xf0) === 0x90) k.outside++; return; }
    }
    k.events.push({ at: k.originPos + (at - k.originTime) / k.msPerStep, bytes: [...bytes] });
  }, []);

  // The chosen input: listen while it is chosen.
  useEffect(() => {
    const input = inputId ? access.current?.inputs?.get(inputId) : undefined;
    if (!input) return;
    const onMessage = (e: MIDIMessageEvent): void => { if (e.data) feed([...e.data], e.timeStamp || performance.now()); };
    input.onmidimessage = onMessage;
    return () => { if (input.onmidimessage === onMessage) input.onmidimessage = null; };
  }, [inputId, inputs, feed]);

  const start = useCallback((): boolean => {
    const { track, player, setStatus } = opts.current;
    if (!isNoteTrack(track)) { setStatus({ text: "Record works on Synth 1, Synth 2, MIDI 1 and MIDI 2: choose one of them first", error: true }); return false; }
    const t = TRACK_NAMES.indexOf(track);
    const now = performance.now();
    const w = player.where(now, t);
    if (!w) { setStatus({ text: `${track} is not playing a pattern, so there is nothing to record into`, error: true }); return false; }
    take.current = { track, t, pattern: w.pattern, length: w.length, firstStep: w.firstStep, originTime: now, originPos: w.step, msPerStep: w.msPerStep, events: [], outside: 0 };
    setRecording({ track, pattern: w.pattern });
    setStatus({ text: `Recording into ${track} pattern ${w.pattern} (${modeRef.current})` });
    return true;
  }, []);

  /** Ends the take and writes it as one undoable edit. */
  const finish = useCallback(async (): Promise<void> => {
    const k = take.current;
    take.current = null;
    setRecording(null);
    const { projectId, root, setStatus, fail, bump } = opts.current;
    if (!k || !projectId) return;
    const to = k.originPos + (performance.now() - k.originTime) / k.msPerStep;
    const span = { from: k.originPos, to };
    const notes = playedNotes(k.events, to), ccs = playedCcs(k.events, k.t);
    const where = `${k.track} pattern ${k.pattern}`;
    const outside = k.outside ? `; ${k.outside} note${k.outside > 1 ? "s" : ""} played while another pattern played were left out` : "";
    try {
      const [pat, auto] = await Promise.all([call("getPattern", projectId, k.track, k.pattern), call("getAutomation", projectId, k.track, k.pattern)]);
      if (pat.kind !== "notes") return;
      const existing: StepNote[][] = Array.from({ length: k.length }, (_, s) => pat.steps.find((x) => x.step === k.firstStep + s)?.notes ?? []);
      const r = mergeTake({ length: k.length, existing, notes, root, mode: modeRef.current, span });
      const lanesNow: (number | null)[][] = [];
      for (const l of auto.lanes) lanesNow[l.lane - 1] = l.points;
      const lanes = mergeLanes({ length: k.length, firstStep: k.firstStep - 1, existing: lanesNow, ccs, mode: modeRef.current, span });
      if (!r.changed.length && !lanes.length) {
        setStatus({ text: `Recorded nothing into ${where}${overflowText(r, k.firstStep)}${outside}`, error: r.overflow.length > 0 });
        return;
      }
      await call("recordTake", projectId, k.track, k.pattern, {
        steps: r.changed.map((s) => ({ step: k.firstStep + s, notes: r.steps[s]! })),
        lanes: lanes.map((l) => ({ lane: l.lane + 1, points: l.points })),
      });
      bump();
      const moves = lanes.length ? ` and ${lanes.length} automation lane${lanes.length > 1 ? "s" : ""}` : "";
      const clamped = r.clamped ? `; ${r.clamped} long note${r.clamped > 1 ? "s" : ""} cut to 16 steps` : "";
      const range = r.outOfRange ? `; ${r.outOfRange} note${r.outOfRange > 1 ? "s" : ""} out of range left out` : "";
      setStatus({ text: `Recorded ${r.written} note${r.written === 1 ? "" : "s"}${moves} into ${where} (${modeRef.current}, one undo)${overflowText(r, k.firstStep)}${clamped}${range}${outside}`, error: r.overflow.length > 0 });
    } catch (e) { fail(e); }
  }, []);

  // A take runs while armed and playing; stopping either ends it.
  useEffect(() => {
    if (armed && o.player.playing && !take.current) { if (!start()) setArmed(false); }
    else if ((!armed || !o.player.playing) && take.current) { void finish(); if (!o.player.playing) setArmed(false); }
  }, [armed, o.player.playing, start, finish]);

  // Opening another project ends recording without writing.
  useEffect(() => () => { take.current = null; setRecording(null); setArmed(false); }, [o.projectId]);

  /** Record on: plays if stopped (the take starts with playback). Off: writes the take. */
  const setRecord = useCallback((on: boolean): void => {
    const { player, setStatus, track, projectId } = opts.current;
    if (on) {
      if (!projectId) return;
      if (!isNoteTrack(track)) { setStatus({ text: "Record works on Synth 1, Synth 2, MIDI 1 and MIDI 2: choose one of them first", error: true }); return; }
      setArmed(true);
      if (!player.playing) void player.play();
    } else setArmed(false);
  }, []);

  /** Turns the last phrase played (not recorded) into the next empty pattern, as one undoable edit. */
  const capture = useCallback(async (): Promise<void> => {
    const { projectId, track, pattern, tempo, root, player, setStatus, fail, bump, onCaptured } = opts.current;
    if (!projectId) return;
    if (take.current) { setStatus({ text: "Recording: turn Record off before capturing", error: true }); return; }
    if (!isNoteTrack(track)) { setStatus({ text: "Capture works on Synth 1, Synth 2, MIDI 1 and MIDI 2: choose one of them first", error: true }); return; }
    if (!tempo || tempo <= 0) { setStatus({ text: "Capture needs the project's tempo", error: true }); return; }
    const now = performance.now();
    const barOrigin = player.barOrigin(now);
    const c = capturePhrase(buffer.current.events(now), { now, stepMs: 60_000 / tempo / 4, ...(barOrigin !== undefined ? { barOrigin } : {}) }, TRACK_NAMES.indexOf(track));
    if (!c) { setStatus({ text: "Nothing to capture: play something on the MIDI input or with Keys first", error: true }); return; }
    const span = { from: 0, to: c.length };
    const r = mergeTake({ length: c.length, existing: [], notes: c.notes, root, mode: "replace", span });
    const lanes = mergeLanes({ length: c.length, firstStep: 0, existing: [], ccs: c.ccs, mode: "replace", span });
    try {
      const out = await call("capturePattern", projectId, track, pattern, c.length, {
        steps: r.changed.map((s) => ({ step: s + 1, notes: r.steps[s]! })),
        lanes: lanes.map((l) => ({ lane: l.lane + 1, points: l.points })),
      });
      buffer.current.clear();
      bump();
      onCaptured(out.pattern);
      const moves = lanes.length ? ` and ${lanes.length} automation lane${lanes.length > 1 ? "s" : ""}` : "";
      setStatus({ text: `Captured ${r.written} note${r.written === 1 ? "" : "s"}${moves} into ${track} pattern ${out.pattern} (${c.length} steps, one undo)${overflowText(r, 1)}`, error: r.overflow.length > 0 });
    } catch (e) { fail(e); }
  }, []);

  const chooseInput = (id: string): void => { setInputId(id); remember(INPUT_KEY, id); };
  const setMode = (m: RecordMode): void => { setModeState(m); remember(MODE_KEY, m); };
  return { inputs, inputId, chooseInput, mode, setMode, armed, setRecord, recording, feed, capture };
}

export type Recorder = ReturnType<typeof useRecorder>;
