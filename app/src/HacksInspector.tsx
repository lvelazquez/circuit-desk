// The Inspector's CIRCUIT-HACKS controls: sequencer data the mod keeps in the project, written in the
// layout its release candidates (RC4) read. Shown only with that firmware chosen; with the official
// one a note says what is needed, and whatever the project stores is left as it is.
import type { ArpIn, TrackName } from "@circuit-desk/core-service";
import { call } from "./desk.ts";
import { NumberField } from "./NumberField.tsx";
import { isDrum } from "./tracks.ts";
import { useServiceData } from "./ui/useServiceData.ts";

export interface HacksContext {
  projectId: string;
  version: number;
  /** CIRCUIT-HACKS is the chosen firmware. */
  circuitHacks: boolean;
  /** Runs one undoable edit and reports it. */
  run: (label: string, f: () => Promise<unknown>) => void;
}

const UNVERIFIED = "Written as the firmware's own pads write it, from its published code; not yet checked on a device.";

const Badge = () => <span className="badge" data-tip={UNVERIFIED}>unverified</span>;

const useMods = (h: HacksContext, track: TrackName, pattern: number) => {
  const { data, error } = useServiceData(h.circuitHacks ? "getSequencerMods" : null, [h.projectId, track, pattern], [h.projectId, track, pattern, h.version, h.circuitHacks]);
  return { data: data && data.track === track && data.pattern === pattern ? data : null, error };
};

const NOTE_MUTATE = ["Off", "Octave 6 %", "Scale note 6 %", "Octave 6 % + scale 6 %", "Scale note 12 %", "Octave 12 %", "Scale note 25 %", "Octave 25 % + scale 50 %"];
const DRUM_MUTATE = ["Off", "Neighbour sample 25 %", "Sample 8 away 25 %", "Either, 12 % each"];
const DYNAMICS = ["Off", "Drunk timing", "Drunk + accents", "Accents", "Dragging + accents", "Dragging", "Balanced velocity", "Accent velocity"];

/** The selected step's frequency, random-mutate and dynamics. `filled`: the step has a note or a hit. */
export function StepMods({ hacks, track, pattern, step, filled }: { hacks: HacksContext; track: TrackName; pattern: number; step: number; filled: boolean }) {
  const { data, error } = useMods(hacks, track, pattern);
  if (!hacks.circuitHacks) {
    return <p className="hint">Step frequency, random-mutate and dynamics need CIRCUIT-HACKS (Playback ▾ › Your Circuit's firmware). Any the project stores are kept.</p>;
  }
  if (error) return <p className="hint" role="alert">{error}</p>;
  const drum = isDrum(track);
  const m = data?.steps.find((s) => s.step === step) ?? { frequency: 1, mutate: 0, dynamics: 0 };
  const set = (mods: Partial<typeof m>, what: string): void =>
    hacks.run(`${track} step ${step} ${what} (unverified on a device)`, () => call("setStepMods", hacks.projectId, track, pattern, step, mods));
  const select = (label: string, key: "mutate" | "dynamics" | "frequency", options: readonly string[], first: number, tip: string) => (
    <div className="row">
      <label>{label}
        <select data-tip={tip} value={m[key]} disabled={!data || !filled} onChange={(e) => set({ [key]: Number(e.target.value) }, `${label.toLowerCase()}: ${e.target.selectedOptions[0]?.textContent ?? e.target.value}`)}>
          {options.map((o, i) => <option key={o} value={i + first}>{o}</option>)}
        </select>
      </label>
    </div>
  );
  return (
    <fieldset>
      <legend>CIRCUIT-HACKS step mods <Badge /></legend>
      {!filled && <p className="hint">Add a {drum ? "hit" : "note"} to this step first, as on the device.</p>}
      {select("Plays", "frequency", ["Every time", ...[2, 3, 4, 5, 6, 7, 8].map((n) => `Last of every ${n}`)], 1,
        drum ? "How often the step plays: the last of every n times round. On drums the release candidates start the count again when the track changes pattern."
          : "How often the step plays: the last of every n plays of its pattern, counted from Play.")}
      {select("Random-mutate", "mutate", drum ? DRUM_MUTATE : NOTE_MUTATE, 0,
        drum ? "By chance each time, the hit plays another sample: beside it in its row of 8, or 8 away." : "By chance each time, a note moves to another note of the scale or by an octave.")}
      {select("Dynamics", "dynamics", DYNAMICS, 0,
        drum ? "Random velocity and lateness on every play: drunk and dragging push the hit later in its step, accents raise it, balanced and accent vary it both ways."
          : "Random velocity and timing on every play: drunk and dragging move notes inside the step and change their length, accents raise velocity.")}
      <p className="hint">As the release candidates (RC4) read it. Betas from 5.3 and Alpha 7 give random-mutate and dynamics other meanings.</p>
    </fieldset>
  );
}

const ARP_ORDERS = [["up", "Up"], ["down", "Down"], ["pingpong", "Ping-pong"], ["random", "Random"], ["fractal", "Fractal"], ["deconstructed", "Deconstructed"]] as const;
const ARP_RATES = ["1/32T", "1/32", "1/16T", "1/16", "1/8T", "1/8", "1/4T", "1/4"] as const;
const ARP_MODIFIERS = [
  ["spread", "Octaves", ["None", "1 up", "1 up, 1 down", "2 up, 1 down"], "The octaves the arpeggio adds above and below the chord."],
  ["octaveEvery", "Octave moves", ["After each pass", "Every note", "Every 3 notes", "Every 4 notes"], "When the arpeggio steps to the next octave."],
  ["groove", "Groove", ["None", "Note, dotted note", "Swing 2:1", "Every note twice"], "The rhythm of the arpeggio's notes."],
  ["reset", "Reset", ["None", "After 1 note", "After 3 notes", "After 5 notes"], "After one pass, play this many notes of the next, then start again from the first."],
] as const;

type Mods = NonNullable<ReturnType<typeof useMods>["data"]>;

function Arpeggiator({ hacks, track, pattern, arp }: { hacks: HacksContext; track: TrackName; pattern: number; arp: NonNullable<Mods["arpeggiator"]> }) {
  const set = (edit: ArpIn, what: string): void => {
    if (isDrum(track)) return;
    hacks.run(`${track} pattern ${pattern} ${what} (unverified on a device)`, () => call("setArpeggiator", hacks.projectId, track, pattern, edit));
  };
  return (
    <fieldset>
      <legend>CIRCUIT-HACKS arpeggiator <Badge /></legend>
      <div className="row">
        <label className="check" data-tip="Steps with two or more notes play them one at a time. Steps with a single note play as usual.">
          <input type="checkbox" checked={arp.on} onChange={(e) => set({ on: e.target.checked }, `arpeggiator ${e.target.checked ? "on" : "off"}`)} /> Arpeggiator on
        </label>
      </div>
      {arp.on && (
        <>
          <div className="row">
            <label>Order
              <select data-tip="The order the chord's notes play in. It walks them in the order the step stores them, usually the order they were entered." value={arp.order}
                onChange={(e) => set({ order: e.target.value as typeof arp.order }, `arpeggiator order ${e.target.value}`)}>
                {ARP_ORDERS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
              </select>
            </label>
            <label>Rate
              <select data-tip="How long each arpeggio note lasts. Pattern follows the pattern's sync rate." value={arp.rate ?? ""}
                onChange={(e) => set({ rate: (e.target.value || null) as typeof arp.rate }, `arpeggiator rate ${e.target.value || "of the pattern"}`)}>
                <option value="">Pattern</option>
                {ARP_RATES.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </label>
          </div>
          {ARP_MODIFIERS.map(([key, label, options, tip]) => (
            <div className="row" key={key}>
              <label>{label}
                <select data-tip={tip} value={arp[key]} onChange={(e) => set({ [key]: Number(e.target.value) }, `arpeggiator ${label.toLowerCase()}: ${e.target.selectedOptions[0]?.textContent ?? e.target.value}`)}>
                  {options.map((o, i) => <option key={o} value={i}>{o}</option>)}
                </select>
              </label>
            </div>
          ))}
        </>
      )}
    </fieldset>
  );
}

/** The pattern's CIRCUIT-HACKS settings: its own play order, and a note pattern's arpeggiator. */
export function PatternMods({ hacks, track, pattern }: { hacks: HacksContext; track: TrackName; pattern: number }) {
  const { data, error } = useMods(hacks, track, pattern);
  if (!hacks.circuitHacks) {
    return <p className="hint">Fractal and deconstructed play orders and the arpeggiator need CIRCUIT-HACKS. Any the project stores are kept.</p>;
  }
  if (error) return <p className="hint" role="alert">{error}</p>;
  const order = data?.playOrder ?? "off";
  return (
    <>
    <fieldset>
      <legend>CIRCUIT-HACKS play order <Badge /></legend>
      <div className="row">
        <label>Play order
          <select data-tip="Fractal plays step 1, then 1 2, then 1 2 3, up to the whole pattern. Deconstructed walks the diagonals of each 4 by 4 half. Either replaces Direction, which is set to Forward." value={order} disabled={!data}
            onChange={(e) => { const v = e.target.value as typeof order; hacks.run(`${track} pattern ${pattern} play order ${v} (unverified on a device)`, () => call("setPlayOrder", hacks.projectId, track, pattern, v)); }}>
            <option value="off">Off (use Direction)</option>
            <option value="fractal">Fractal</option>
            <option value="deconstructed">Deconstructed</option>
          </select>
        </label>
      </div>
      {order !== "off" && <p className="hint">Choosing a Direction turns this off, as on the device.</p>}
    </fieldset>
    {data?.arpeggiator && <Arpeggiator hacks={hacks} track={track} pattern={pattern} arp={data.arpeggiator} />}
    </>
  );
}

const PATTERNS = [1, 2, 3, 4, 5, 6, 7, 8] as const;

const useChains = (h: HacksContext) => useServiceData(h.circuitHacks ? "getChainSettings" : null, [h.projectId], [h.projectId, h.version, h.circuitHacks]);

/** The release candidates' chain rule of the pattern, and the project's chain mode. */
export function ChainRules({ hacks, track, pattern }: { hacks: HacksContext; track: TrackName; pattern: number }) {
  const { data } = useMods(hacks, track, pattern);
  const { data: chains } = useChains(hacks);
  if (!hacks.circuitHacks) return <p className="hint">Chain rules and scene repeats need CIRCUIT-HACKS. Any the project stores are kept.</p>;
  if (!data || !chains) return null;
  if (chains.blocked) return <p className="hint">Chain rules cannot be edited: {chains.blocked}.</p>;
  const rule = data.chainRule;
  const set = (next: typeof rule): void => hacks.run(
    `${track} pattern ${pattern} chain rule ${next ? `${next.times} × then ${next.then}${next.orElse ? `, next time ${next.orElse}` : ""}` : "removed"} (unverified on a device)`,
    () => call("setChainRule", hacks.projectId, track, pattern, next));
  return (
    <fieldset>
      <legend>CIRCUIT-HACKS chain rule <Badge /></legend>
      <div className="row">
        <label className="check" data-tip="Every track follows its patterns' rules instead of only From–To. For scenes, set it per scene in the Scenes view.">
          <input type="checkbox" checked={chains.chainMode} onChange={(e) => hacks.run(`chain mode ${e.target.checked ? "on" : "off"} (unverified on a device)`, () => call("setChainMode", hacks.projectId, e.target.checked))} /> Chain mode
        </label>
      </div>
      <div className="row">
        <label>After pattern {pattern}, jump to
          <select data-tip="The pattern this one jumps to after its plays. That pattern plays once and the track comes back, unless it has a rule of its own." value={rule?.then ?? ""}
            onChange={(e) => set(e.target.value ? { times: rule?.times ?? 1, then: Number(e.target.value), orElse: rule?.orElse ?? null } : null)}>
            <option value="">No rule</option>
            {PATTERNS.filter((n) => n !== pattern).map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      </div>
      {rule && (
        <div className="row">
          <NumberField tip="How many times this pattern plays before it jumps." label="Plays first" value={rule.times} min={1} max={8} onCommit={(v) => set({ ...rule, times: v })} />
          <label>Next time
            <select data-tip="Where it jumps every other time; Same keeps to one target." value={rule.orElse ?? ""} onChange={(e) => set({ ...rule, orElse: e.target.value ? Number(e.target.value) : null })}>
              <option value="">Same</option>
              {PATTERNS.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        </div>
      )}
      <p className="hint">For the release candidates (RC4). Betas from 5.59 and Alpha 7 chain pattern groups instead and ignore these.</p>
    </fieldset>
  );
}

/** A scene's chain mode flag and repeats, in the Scenes view. */
export function SceneChain({ hacks, scene }: { hacks: HacksContext; scene: number }) {
  const { data } = useChains(hacks);
  if (!hacks.circuitHacks) return <p className="hint">Scene repeats and chain rules need CIRCUIT-HACKS. Any the project stores are kept.</p>;
  const s = data?.scenes[scene - 1];
  if (!data || !s) return null;
  if (data.blocked) return <p className="hint">Scene repeats cannot be edited: {data.blocked}.</p>;
  const set = (settings: { chainMode?: boolean; repeats?: number }, what: string): void =>
    hacks.run(`scene ${scene} ${what} (unverified on a device)`, () => call("setSceneChainSettings", hacks.projectId, scene, settings));
  return (
    <div className="row" role="group" aria-label={`CIRCUIT-HACKS settings of scene ${scene}`}>
      <NumberField tip="How many times this scene plays before the next one in the scene chain." label="Repeats" value={s.repeats} min={1} max={8} onCommit={(v) => set({ repeats: v }, `repeats ${v}`)} />
      <label className="check" data-tip="While this scene plays, every track follows its patterns' chain rules.">
        <input type="checkbox" checked={s.chainMode} onChange={(e) => set({ chainMode: e.target.checked }, `chain mode ${e.target.checked ? "on" : "off"}`)} /> Chain mode
      </label>
      <Badge />
    </div>
  );
}
