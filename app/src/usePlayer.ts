// Plays the open project through a Web MIDI output: the Circuit over USB, or anything else (the
// IAC bus into Live, a soft synth). Edits made while playing are picked up from the same position.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Arrangement } from "@circuit-desk/export";
import { PreviewEngine } from "@circuit-desk/engine";
import { playheads, Schedule, trackPosition, type TimedMessage } from "@circuit-desk/playback";
import { appOutput, audioContext, novaRender, packLoader } from "./audio.ts";
import { logEvent } from "./capture.ts";
import { call } from "./desk.ts";
import type { MidiSetting } from "./midiSounds.ts";
import { masterFx } from "./masterFx.ts";
import { loadMidiMap, saveMidiMap, type MidiMap } from "./midiMap.ts";
import { setHeads } from "./playheads.ts";
import { remember, remembered } from "./storage.ts";

/** The built-in preview engine's entry in the output list. */
export const PREVIEW_PORT = "preview";

const PUMP_MS = 25;
const PORT_KEY = "circuit-desk.midi-output";
const TARGET_KEY = "circuit-desk.play-target";
const FX_KEY = "circuit-desk.fx";

/**
 * circuit: the Circuit's own channels and drum notes. custom: the user's per-track map (also used
 * by the MIDI and Live exports). live: the play-along Live set's.
 */
export type PlayTarget = "circuit" | "custom" | "live";
const parseTarget = (v: string | null): PlayTarget => (v === "live" || v === "custom" ? v : "circuit");

/** What plays: the chains the project was saved with, its scene chain, one scene, or one pattern on every track. */
export type PlayFrom = { kind: "current" } | { kind: "scenes" } | { kind: "scene"; n: number } | { kind: "pattern"; n: number };
export const playFromValue = (f: PlayFrom): string => (f.kind === "scene" || f.kind === "pattern" ? `${f.kind}:${f.n}` : f.kind);
export function parsePlayFrom(v: string): PlayFrom {
  const [kind, n] = v.split(":");
  const num = Number(n);
  if (kind === "scene" && num >= 1 && num <= 16) return { kind, n: num };
  if (kind === "pattern" && num >= 1 && num <= 8) return { kind, n: num };
  return { kind: kind === "scenes" ? "scenes" : "current" };
}
const arrangementOptions = (f: PlayFrom): { source?: "scenes" | "current"; scene?: number; pattern?: number } =>
  f.kind === "scene" ? { scene: f.n } : f.kind === "pattern" ? { pattern: f.n } : { source: f.kind };
/** What to ask the service for: the part that plays, with the target's channels and drum notes. */
const arrangementRequest = (f: PlayFrom, target: PlayTarget, map: MidiMap) => ({
  ...arrangementOptions(f),
  ...(target === "live" ? { target: "live" as const } : target === "custom" ? { midi: map } : {}),
});

export interface PortInfo { id: string; name: string }


export function usePlayer(projectId: string | null, version: number, midi: MidiSetting) {
  const [access, setAccess] = useState<MIDIAccess | null>(null);
  const [ports, setPorts] = useState<PortInfo[]>([]);
  const [portId, setPortId] = useState<string | null>(remembered(PORT_KEY) ?? PREVIEW_PORT);
  const [target, setTarget] = useState<PlayTarget>(parseTarget(remembered(TARGET_KEY)));
  const [midiMap, setMidiMapState] = useState<MidiMap>(loadMidiMap);
  const [playing, setPlaying] = useState(false);
  const [clock, setClock] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sched = useRef<Schedule | null>(null);
  const engine = useRef<PreviewEngine | null>(null);
  const preview = portId === PREVIEW_PORT;
  const arr = useRef<Arrangement | null>(null);
  const [playFrom, setPlayFromState] = useState<PlayFrom>({ kind: "current" });
  const playFromRef = useRef<PlayFrom>({ kind: "current" });
  const [fx, setFxState] = useState(remembered(FX_KEY) !== "off");
  const fxRef = useRef(fx);
  // Mute and solo (playback only). A change while playing hands over to a new schedule.
  const [muted, setMuted] = useState<ReadonlySet<number>>(new Set());
  const [solo, setSolo] = useState<number | null>(null);
  const silentRef = useRef<ReadonlySet<number>>(new Set());
  const [mixVersion, setMixVersion] = useState(0);
  useEffect(() => {
    silentRef.current = solo === null ? muted : new Set([0, 1, 2, 3, 4, 5, 6, 7].filter((t) => t !== solo));
    setMixVersion((v) => v + 1);
  }, [muted, solo]);
  const toggleMute = useCallback((t: number): void => setMuted((m) => { const n = new Set(m); if (n.has(t)) n.delete(t); else n.add(t); return n; }), []);
  const toggleSolo = useCallback((t: number): void => setSolo((cur) => (cur === t ? null : t)), []);

  useEffect(() => {
    setPorts([{ id: PREVIEW_PORT, name: "Built-in preview" }]);
    if (!navigator.requestMIDIAccess) return;
    navigator.requestMIDIAccess({ sysex: false }).then((a) => {
      if (a.sysexEnabled) { setError("MIDI was opened with SysEx; playback is off to stay safe"); return; }
      const list = (): void => setPorts([{ id: PREVIEW_PORT, name: "Built-in preview" }, ...[...a.outputs.values()].map((o) => ({ id: o.id, name: o.name ?? o.id }))]);
      a.onstatechange = list;
      setAccess(a); list();
    }, (e: unknown) => setError(`MIDI: ${(e as Error).message}`));
  }, []);

  // Set while the firmware installer is open: nothing may reach the Circuit during a transfer.
  const midiPaused = useRef(false);
  const output = useCallback((): MIDIOutput | null => (!midiPaused.current && access && portId && portId !== PREVIEW_PORT ? access.outputs.get(portId) ?? null : null), [access, portId]);
  /** Sends notes, CC and clock only: a SysEx start byte (0xF0) never leaves the app. */
  const send = useCallback((msgs: TimedMessage[]): void => {
    if (preview) { engine.current?.handle(msgs); return; }
    const o = output();
    if (o) for (const m of msgs) if (m.bytes.length && m.bytes[0] !== 0xf0 && m.bytes[0] !== 0xf7) o.send(m.bytes, m.at);
  }, [output, preview]);

  /** Makes the engine (first time) and loads the drum samples this arrangement uses. */
  const prepare = useCallback(async (a: Arrangement, editWhilePlaying = false): Promise<void> => {
    if (!preview || !projectId) return;
    if (!engine.current) {
      // Through the capture tap, and every message logged, so a sound report has what was played.
      engine.current = new PreviewEngine(audioContext(), { output: await appOutput() });
      engine.current.listener = (e) => logEvent({ ...e, source: "player" });
    }
    const pack = await call("packSamples", projectId);
    const flips = a.tracks.slice(4).map((t) => [...new Set(t.notes.flatMap((n) => (n.sample !== undefined ? [n.sample] : [])))]);
    await engine.current.loadDrums(pack.drums, flips, packLoader(projectId));
    // Synth 1/2 play their own patches (re-read each time: edits may change them), MIDI 1/2 their preview
    // sounds or, with CIRCUIT-HACKS, the own synth.
    const nova = await novaRender(projectId, midi, a.bpm);
    // The own synth first: useNova then leaves the tracks it holds.
    await engine.current.useOwn(nova.moduleUrl, nova.own ?? [null, null]);
    // An edit while playing keeps the macro positions the automation has set.
    await engine.current.useNova(nova.moduleUrl, nova.patches, editWhilePlaying, nova.tables ?? null);
    // Levels, pans, sidechains, drum knobs, reverb and delay, as the project stores them.
    await engine.current.useSound(nova.moduleUrl, await call("soundSettings", projectId), a.bpm);
    // CIRCUIT-HACKS' Master FX, as the panel has it; the official firmware has none.
    if (midi.circuitHacks) await engine.current.useMasterFx(nova.moduleUrl, masterFx.get(), a.bpm);
    else engine.current.removeMasterFx();
    engine.current.setFx(fxRef.current);
  }, [preview, projectId, midi]);

  useEffect(() => masterFx.subscribe(() => engine.current?.setMasterFx(masterFx.get())), []);
  // The knobs and slots start from what the project stores, when it or the firmware changes.
  useEffect(() => {
    let live = true;
    if (!midi.circuitHacks) engine.current?.removeMasterFx();
    masterFx.dispatch({ type: "releaseAll" });
    if (projectId) void call("masterFxSettings", projectId).then((stored) => { if (live) masterFx.dispatch({ type: "load", stored }); }, (e: unknown) => setError((e as Error).message));
    return () => { live = false; };
  }, [projectId, midi.circuitHacks]);

  const stop = useCallback((): void => {
    if (sched.current) send(sched.current.stop(performance.now()));
    engine.current?.silence();
    sched.current = null; setPlaying(false); setHeads([]);
  }, [send]);

  const play = useCallback(async (): Promise<void> => {
    if (!projectId) return;
    if (!preview && !output()) { setError(midiPaused.current ? "MIDI output is paused while the firmware installer is open" : "Choose an output first"); return; }
    try {
      const a = await call("arrangement", projectId, arrangementRequest(playFromRef.current, target, midiMap));
      if (!a.tracks.some((t) => t.notes.length)) { setError("Nothing to play: the current patterns have no notes"); return; }
      arr.current = a;
      await prepare(a);
      const s = new Schedule(a, { clock, muted: silentRef.current });
      send(s.play(performance.now()));
      sched.current = s; setPlaying(true); setError(null);
    } catch (e) { setError((e as Error).message); }
  }, [projectId, output, clock, send, target, midiMap, preview, prepare]);

  /** The FX switch (built-in preview only): off plays every track dry, without patch effects or drum knobs. */
  const setFx = useCallback((on: boolean): void => {
    fxRef.current = on; setFxState(on); remember(FX_KEY, on ? "on" : "off");
    engine.current?.setFx(on);
  }, []);

  /** Changes what plays. While playing, the new part starts from its beginning at once. */
  const choosePlayFrom = useCallback((f: PlayFrom, start = false): void => {
    playFromRef.current = f; setPlayFromState(f);
    if (sched.current) { send(sched.current.stop(performance.now())); engine.current?.silence(); sched.current = null; setPlaying(false); setHeads([]); void play(); }
    else if (start) void play();
  }, [send, play]);

  /** Pauses or resumes MIDI output. Pausing stops playback first, so its note-offs still go out. */
  const pauseMidi = (paused: boolean): void => {
    if (paused && !midiPaused.current && !preview) stop();
    midiPaused.current = paused;
  };

  // Pump the schedule and move the playhead.
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => { const s = sched.current; if (s) send(s.pump(performance.now())); }, PUMP_MS);
    let frame = 0, last = "";
    const draw = (): void => {
      const s = sched.current, a = arr.current;
      if (s && a) {
        const h = playheads(a, s.position(performance.now()));
        const key = JSON.stringify(h);
        if (key !== last) { last = key; setHeads(h); }
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => { clearInterval(timer); cancelAnimationFrame(frame); };
  }, [playing, send]);

  // An edit while playing: carry on from the same place with the new notes.
  useEffect(() => {
    if (!playing || !projectId) return;
    let live = true;
    void call("arrangement", projectId, arrangementRequest(playFromRef.current, target, midiMap)).then((a) => {
      const old = sched.current;
      if (!live || !old) return;
      void prepare(a, true); // new sample flips load in the background; until then they use the track's sample
      const now = performance.now(), at = old.position(now) % a.length;
      send(old.stop(now, true));
      engine.current?.releaseFxSequencer();
      const s = new Schedule(a, { clock, muted: silentRef.current });
      s.play(now, at);
      arr.current = a; sched.current = s;
    }, (e: unknown) => setError((e as Error).message));
    return () => { live = false; };
  }, [version, mixVersion, midiMap, midi]); // only an edit, a mute, a solo, a channel or a sound change restarts the schedule

  // Opening another project stops playback.
  useEffect(() => () => stop(), [projectId]);

  /**
   * Where track `t` (0–7) is at `at` (the performance.now() clock, as MIDI input timestamps): its
   * pattern and fractional step from the first step, with ms per step. Null when not playing it.
   */
  const where = useCallback((at: number, t: number) => {
    const s = sched.current, a = arr.current;
    if (!s || !a || !s.isRunning) return null;
    const p = trackPosition(a, s.position(at), t);
    return p ? { ...p, msPerStep: (p.stepTicks * 60_000) / a.bpm / a.ppq } : null;
  }, []);
  /** While playing: a time (performance.now() clock) a bar line of the arrangement falls on. */
  const barOrigin = useCallback((now: number): number | undefined => {
    const s = sched.current, a = arr.current;
    if (!s || !a || !s.isRunning) return undefined;
    const bar = a.ppq * 4;
    return now - (s.position(now) % bar) * (60_000 / a.bpm / a.ppq);
  }, []);

  const choosePort = (id: string): void => { if (playing) stop(); setPortId(id || null); if (id) remember(PORT_KEY, id); };
  const chooseTarget = (t: PlayTarget): void => { if (playing) stop(); setTarget(t); remember(TARGET_KEY, t); };
  /** Changes the custom map; while playing, the schedule carries on from the same place on the new channels. */
  const setMidiMap = (m: MidiMap): void => { setMidiMapState(m); saveMidiMap(m); };
  /** The map the exports use: the custom one when chosen, otherwise the Circuit's (null: the service's default). */
  const exportMap = target === "custom" ? midiMap : null;
  return { ports, portId, choosePort, target, chooseTarget, midiMap, setMidiMap, exportMap, playing, play, stop, clock, setClock, error, liveOutput: output, pauseMidi, playFrom, choosePlayFrom, fx, setFx, muted, solo, toggleMute, toggleSolo, where, barOrigin, midi };
}

export type Player = ReturnType<typeof usePlayer>;
