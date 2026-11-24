// Pack view › Import a sample: a WAV or AIFF file into one of the pack's 64 sample slots
// (PCM/NN_Name.wav), converted to 48 kHz 16-bit mono. Same steps as Write to Card: choose, review
// the plan (conversion, sample memory, what is backed up and removed), confirm, import. A pack in
// the read-only card copy is first copied to ~/Circuit Desk/Packs.
import { useEffect, useState } from "react";
import type { DeskService } from "../electron/api.ts";
import { DoneView, PlanView } from "./CardDialog.tsx";
import { bridge, call } from "./desk.ts";

type Plan = Awaited<ReturnType<DeskService["sampleImportPlan"]>>;
type Done = Awaited<ReturnType<DeskService["sampleImport"]>>;
type Place = Awaited<ReturnType<DeskService["packPlace"]>>;

const pad2 = (n: number): string => String(n).padStart(2, "0");

export function SampleImport({ projectId, pack, samples, onOpen, onChanged }: {
  projectId: string;
  /** The pack folder (above Sessions/). */
  pack: string;
  samples: { index: number; name: string }[];
  /** Open a project file (the copy of this project in a new local pack). */
  onOpen: (path: string) => void;
  /** The pack's samples changed. */
  onChanged: () => void;
}) {
  const [place, setPlace] = useState<Place | null>(null);
  const [slot, setSlot] = useState(0);
  const [name, setName] = useState("");
  const [audio, setAudio] = useState<string | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [ok, setOk] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { call("packPlace", pack).then(setPlace, (e: unknown) => setError((e as Error).message)); }, [pack]);
  // A new choice drops the plan: the confirmation is always for the plan shown.
  useEffect(() => { setPlan(null); setOk(false); }, [slot, name, audio, pack]);

  const run = async (f: () => Promise<void>): Promise<void> => {
    setError(null); setBusy(true);
    try { await f(); } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };
  const choose = (): Promise<void> => run(async () => { const p = await bridge().pickAudio(); if (p) { setAudio(p); setDone(null); } });
  const review = (): Promise<void> => run(async () => { if (audio) setPlan(await call("sampleImportPlan", pack, slot, audio, name.trim() ? { name: name.trim() } : {})); });
  const commit = (): Promise<void> => run(async () => {
    if (!audio || !plan || !ok) return;
    setDone(await call("sampleImport", pack, slot, audio, { ...(name.trim() ? { name: name.trim() } : {}), confirm: true, token: plan.token }));
    setPlan(null); setOk(false); onChanged();
  });
  const copyLocal = (): Promise<void> => run(async () => {
    const r = await call("copyPackLocal", pack, projectId);
    if (r.project) onOpen(r.project);
  });

  const used = (n: number): string => samples.find((s) => s.index === n)?.name ?? "empty";
  const file = (p: string): string => p.split("/").pop() ?? p;

  return (
    <section className="pack-import" aria-label="Import a sample">
      <h2 className="section-title">Import a sample</h2>
      {!place ? <p className="hint">Checking where this pack is…</p> : place.kind === null ? (
        <div className="row">
          <p className="hint">This pack is read-only here (Circuit Desk writes only to a card or to a local pack copy). Make a local copy in ~/Circuit Desk/Packs to import samples into it.</p>
          <button type="button" className="btn" disabled={busy} onClick={() => void copyLocal()}
            data-tip="Copy this pack's files (as they are on disk) to ~/Circuit Desk/Packs and open this project from the copy. The original pack is not changed; unsaved edits stay in the project open now.">Make a local copy</button>
        </div>
      ) : (
        <>
          <p className="hint">
            {place.kind === "card" ? `On the card ${place.label}: ` : "In a local pack copy: "}
            WAV or AIFF, converted to 48 kHz, 16-bit, mono (the format of every sample on the card). The slot's old sample is backed up first.
          </p>
          <div className="row card-choice">
            <label>Slot
              <select id="import-slot" value={slot} onChange={(e) => setSlot(Number(e.target.value))}
                data-tip="The sample slot: the file's NN_ number (shown as sample NN + 1 above). A slot that holds a sample is replaced; projects using that slot play the new one.">
                {Array.from({ length: 64 }, (_, n) => <option key={n} value={n}>{pad2(n)} · {used(n)}</option>)}
              </select>
            </label>
            <label>Name
              <input type="text" id="import-name" value={name} maxLength={23} placeholder={audio ? file(audio).replace(/\.[^.]+$/, "") : "from the file"} onChange={(e) => setName(e.target.value)}
                data-tip="The sample's name on the card (up to 23 characters; characters the card cannot hold become _). Empty: the file's name." />
            </label>
            <button type="button" className="btn" disabled={busy} onClick={() => void choose()}
              data-tip="Choose a WAV or AIFF file. Nothing is written yet.">Choose audio file…</button>
          </div>
          {audio && <p className="hint">File: <code>{file(audio)}</code></p>}
          <div className="row">
            <button type="button" className="btn" disabled={!audio || busy} onClick={() => void review()}
              data-tip="Convert the file in memory and show what importing would do: the format change, the pack's sample memory after it, what is written, backed up and removed.">Review import</button>
          </div>
          {plan && (
            <>
              <section className="plan" aria-label="Conversion">
                <h3 className="section-title">Conversion</h3>
                <ul className="plan-list">
                  <li>From {plan.source.container.toUpperCase()}, {plan.source.encoding}, {plan.source.channels === 1 ? "mono" : `${plan.source.channels} channels`}, {plan.source.sampleRate} Hz, {plan.source.seconds.toFixed(2)} s</li>
                  <li>To {plan.conversion.format}, {plan.conversion.seconds.toFixed(2)} s: {plan.conversion.steps.join("; ")}</li>
                  <li>The pack's sample memory after it: {plan.sampleMemory.secondsAfter.toFixed(1)} s of {plan.sampleMemory.secondsLimit.toFixed(1)} s</li>
                </ul>
              </section>
              <PlanView plan={plan} title={`Plan for sample slot ${pad2(slot)}`} />
              <label className="check confirm" data-tip="The import needs this: it is for the plan shown above. Changing the slot, name or file asks for a new plan.">
                <input type="checkbox" id="import-confirm" checked={ok} onChange={(e) => setOk(e.target.checked)} />
                I checked the plan: write <code>{plan.file}</code> to sample slot {pad2(slot)}
              </label>
              <div className="row">
                <button type="button" className="btn btn-commit" disabled={!ok || busy} onClick={() => void commit()}
                  data-tip="Back up the slot's old sample, write the converted file through a temporary file, read it back and compare.">Import</button>
              </div>
            </>
          )}
          <div aria-live="polite">{done && <DoneView done={done} />}</div>
        </>
      )}
      {error && <p className="hint plan-warning" role="alert">{error}</p>}
    </section>
  );
}
