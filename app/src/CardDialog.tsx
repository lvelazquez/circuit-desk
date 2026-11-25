// File › Write to Card…: puts the project's saved copy into a project slot of a pack on a mounted
// SD card. Three steps, each its own control: choose card, pack and slot; review the plan (what is
// written, backed up and removed: nothing is written yet); tick the confirmation and write. Below,
// the backups of earlier writes, each restorable the same way (plan, confirm, restore).
import { useEffect, useState } from "react";
import type { DeskService } from "../electron/api.ts";
import { bridge, call } from "./desk.ts";
import { Modal } from "./ui/Modal.tsx";

type Cards = Awaited<ReturnType<DeskService["cards"]>>;
type Slots = Awaited<ReturnType<DeskService["cardSlots"]>>;
type WritePlan = Awaited<ReturnType<DeskService["cardWritePlan"]>>;
type RestorePlan = Awaited<ReturnType<DeskService["cardRestorePlan"]>>;
type Backups = Awaited<ReturnType<DeskService["cardBackups"]>>;
type Done = Awaited<ReturnType<DeskService["cardWrite"]>>;
type Copy = Awaited<ReturnType<DeskService["lastCopy"]>>;

const pad2 = (n: number): string => String(n).padStart(2, "0");
const file = (p: string): string => p.split("/").pop() ?? p;

/** The plan, as a list a person can check: what is written, backed up and removed, and warnings. */
export function PlanView({ plan, title }: { plan: { writes: { path: string; size: number; replaces: boolean }[]; removes: string[]; backups: { path: string }[]; warnings: string[]; junkBefore: string[]; backupFolder: string; place: { kind: string; label: string; pack: string; removable: string | null } }; title: string }) {
  return (
    <section className="plan" aria-label={title}>
      <h3 className="section-title">{title}: nothing is written yet</h3>
      <ul className="plan-list">
        {plan.writes.map((w) => <li key={w.path}>Write <code>{file(w.path)}</code> ({w.size.toLocaleString()} bytes){w.replaces ? ", replacing the file of that name" : ""}</li>)}
        {plan.removes.map((r) => <li key={r}>Remove <code>{file(r)}</code> (the slot's old file)</li>)}
        {plan.backups.length > 0
          ? <li>Back up first, outside the card: <span className="plan-files">{plan.backups.map((b) => <code key={b.path}>{file(b.path)}</code>)}</span> to <code>{plan.backupFolder.replace("<time>", "(now)")}</code></li>
          : <li>Nothing to back up: the slot is empty.</li>}
        <li>Then read every written file back and compare it byte for byte, and remove any ._ or .DS_Store file macOS adds.</li>
        <li>{plan.place.kind === "card" ? `Card ${plan.place.label}, pack ${plan.place.pack}` : `Local pack copy ${plan.place.pack}`}{plan.place.removable ? ` (${plan.place.removable})` : ""}</li>
      </ul>
      {plan.warnings.map((w) => <p key={w} className="hint plan-warning" role="note">Warning: {w}</p>)}
      {plan.junkBefore.length > 0 && <p className="hint">Already on the card and left as they are: {plan.junkBefore.map(file).join(", ")}.</p>}
    </section>
  );
}

export function DoneView({ done }: { done: Done }) {
  return (
    <div className="plan">
      <p>Written and checked byte for byte: <span className="plan-files">{done.written.map((w) => <code key={w.path}>{file(w.path)}</code>)}</span>.{done.removed.length ? ` Removed ${done.removed.map(file).join(", ")}.` : ""}{done.cleaned.length ? ` Cleaned up ${done.cleaned.length} macOS file${done.cleaned.length > 1 ? "s" : ""} (._ / .DS_Store).` : ""}</p>
      <p className="hint">Backup: <code>{done.backup}</code>. {done.notes.join(" ")}</p>
      <button type="button" className="btn btn-small" onClick={() => void bridge().reveal(done.backup)} data-tip="Show the backup folder in Finder.">Show backup</button>
    </div>
  );
}

export function CardDialog({ projectId, onClose, onStatus }: { projectId: string; onClose: () => void; onStatus: (text: string, error?: boolean) => void }) {
  const [cards, setCards] = useState<Cards | null>(null);
  const [copy, setCopy] = useState<Copy | undefined>(undefined);
  const [cardName, setCardName] = useState("");
  const [packPath, setPackPath] = useState("");
  const [slots, setSlots] = useState<Slots | null>(null);
  const [slot, setSlot] = useState(0);
  const [plan, setPlan] = useState<WritePlan | null>(null);
  const [ok, setOk] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [backups, setBackups] = useState<Backups>([]);
  const [restore, setRestore] = useState<RestorePlan | null>(null);
  const [restoreOk, setRestoreOk] = useState(false);
  const [restored, setRestored] = useState<Done | null>(null);

  const fail = (e: unknown): void => { setError((e as Error).message); setBusy(false); };
  const look = (): void => {
    setError(null);
    call("cards").then((c) => {
      setCards(c);
      const first = c.cards[0];
      setCardName((cur) => (c.cards.some((x) => x.name === cur) ? cur : first?.name ?? ""));
    }, fail);
    call("cardBackups").then(setBackups, fail);
  };
  useEffect(() => { look(); call("lastCopy", projectId).then(setCopy, fail); }, [projectId]);

  const card = cards?.cards.find((c) => c.name === cardName) ?? null;
  useEffect(() => {
    const writable = card?.packs.filter((p) => p.writable) ?? [];
    setPackPath((cur) => (writable.some((p) => p.path === cur) ? cur : writable[0]?.path ?? ""));
  }, [card]);
  useEffect(() => {
    setSlots(null);
    if (packPath) call("cardSlots", packPath).then(setSlots, fail);
  }, [packPath]);
  // Any change of choice drops the plan: the confirmation is always for the plan shown.
  useEffect(() => { setPlan(null); setOk(false); setDone(null); }, [packPath, slot, copy?.path]);

  const saveCopy = async (): Promise<void> => {
    try { const path = await call("saveCopy", projectId); onStatus(`Saved a copy: ${path}`); setCopy(await call("lastCopy", projectId)); } catch (e) { fail(e); }
  };
  const review = async (): Promise<void> => {
    if (!copy) return;
    setError(null); setBusy(true);
    try { setPlan(await call("cardWritePlan", copy.path, packPath, slot)); setOk(false); } catch (e) { fail(e); }
    setBusy(false);
  };
  const write = async (): Promise<void> => {
    if (!copy || !plan || !ok) return;
    setError(null); setBusy(true);
    try {
      const d = await call("cardWrite", copy.path, packPath, slot, { confirm: true, token: plan.token });
      setDone(d); setPlan(null); setOk(false);
      onStatus(`Wrote ${plan.file} to ${card?.name ?? "the card"} and checked it. Backup in ${d.backup}`);
      setSlots(await call("cardSlots", packPath)); setBackups(await call("cardBackups"));
    } catch (e) { fail(e); }
    setBusy(false);
  };
  const reviewRestore = async (id: string): Promise<void> => {
    setError(null); setRestored(null);
    try { setRestore(await call("cardRestorePlan", id)); setRestoreOk(false); } catch (e) { fail(e); }
  };
  const doRestore = async (): Promise<void> => {
    if (!restore || !restoreOk) return;
    setBusy(true);
    try {
      const d = await call("cardRestore", restore.backup, { confirm: true, token: restore.token });
      setRestored(d); setRestore(null); onStatus(`Restored backup ${restore.backup}`);
      setBackups(await call("cardBackups")); if (packPath) setSlots(await call("cardSlots", packPath));
    } catch (e) { fail(e); }
    setBusy(false);
  };

  const slotName = (n: number): string => slots?.sessions.filter((s) => s.slot === n).map((s) => s.name).join(" + ") || "empty";
  const packName = card?.packs.find((p) => p.path === packPath)?.folder ?? "";

  return (
    <Modal title="Write to card" onClose={onClose}>
      <div className="card-dialog">
        <p className="hint">
          Puts this project's saved copy into a project slot on the SD card. Nothing is written until you review the plan and confirm it.
          Whatever the slot held is backed up to ~/Circuit Desk/Card backups first, and can be put back below.
        </p>

        <h3 className="section-title">1. The saved copy</h3>
        {copy === undefined ? <p className="hint">Checking the saved copy…</p> : copy && copy.current
          ? <p className="hint">Writes <code>{file(copy.path)}</code>, saved with every edit made so far.</p>
          : (
            <div className="row">
              <span className="hint">{copy ? "Edits were made since the last saved copy." : "This project has no saved copy yet."}</span>
              <button type="button" className="btn" onClick={() => void saveCopy()} data-tip="Save a copy with the current edits to ~/Circuit Desk/Copies (⌥⌘S); that file is what goes to the card.">Save a copy now</button>
            </div>
          )}

        <h3 className="section-title">2. Card, pack and slot</h3>
        {!cards ? <p className="hint">Looking for cards…</p> : cards.cards.length === 0 ? (
          <div className="row">
            <span className="hint">No card found in {cards.volumesRoot}. Insert the Circuit Tracks SD card (it needs a Tracks folder).</span>
            <button type="button" className="btn" onClick={look} data-tip="Look for mounted cards again.">Look again</button>
          </div>
        ) : (
          <div className="row card-choice">
            <label>Card
              <select id="card-volume" value={cardName} onChange={(e) => setCardName(e.target.value)}
                data-tip={card ? `${card.path}. ${card.removable ? "Removable media" : "Not removable media: refused"} (${card.note}).` : "The mounted SD card."}>
                {cards.cards.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
              </select>
            </label>
            <label>Pack
              <select id="card-pack" value={packPath} onChange={(e) => setPackPath(e.target.value)}
                data-tip="The pack (Tracks/NN_Pack) to write into. Pack 00 and packs that cannot be written are shown but not offered.">
                {card?.packs.map((p) => <option key={p.path} value={p.path} disabled={!p.writable}>{p.folder}{p.writable ? "" : " (not writable)"}</option>)}
              </select>
            </label>
            <label>Slot
              <select id="card-slot" value={slot} onChange={(e) => setSlot(Number(e.target.value))} disabled={!slots}
                data-tip="The project slot: the file's NN_ number. A slot that holds a project is replaced (backed up first).">
                {Array.from({ length: 64 }, (_, n) => <option key={n} value={n}>{pad2(n)} · {slotName(n)}</option>)}
              </select>
            </label>
            <button type="button" className="btn" onClick={look} data-tip="Look for mounted cards again.">Refresh</button>
          </div>
        )}

        <h3 className="section-title">3. Review and write</h3>
        <div className="row">
          <button type="button" className="btn" disabled={!copy || !copy.current || !packPath || !slots || busy} onClick={() => void review()}
            data-tip="Show exactly what writing would do: the file written, what is backed up and removed. Reads the card only.">Review plan</button>
        </div>
        {plan && (
          <>
            <PlanView plan={plan} title={`Plan for slot ${pad2(slot)} of ${packName}`} />
            <label className="check confirm" data-tip="The write needs this: it is for the plan shown above. Changing the card, pack or slot asks for a new plan.">
              <input type="checkbox" id="card-confirm" checked={ok} onChange={(e) => setOk(e.target.checked)} />
              I checked the plan: write <code>{plan.file}</code> to slot {pad2(slot)} of {packName} on {card?.name}
            </label>
            <div className="row">
              <button type="button" className="btn btn-commit" disabled={!ok || busy} onClick={() => void write()}
                data-tip="Back up, write through a temporary file, read back and compare. Refused if the card changed since the plan.">Write to card</button>
            </div>
          </>
        )}
        <div aria-live="polite">{done && <DoneView done={done} />}</div>
        {error && <p className="hint plan-warning" role="alert">{error}</p>}

        <details className="backups">
          <summary data-tip="Put back what an earlier write replaced, and remove what it added.">Restore from a backup ({backups.length})</summary>
          {backups.length === 0 ? <p className="hint">No backups yet.</p> : (
            <ul className="plan-list" aria-label="Backups">
              {backups.slice(0, 20).map((b) => (
                <li key={b.id} className="row">
                  <span>{b.id}: {b.action === "restore" ? "before a restore" : b.action === "import-sample" ? "sample import" : b.action === "restore-own-synth" ? "own-synth restore" : "project write"}, {b.place.pack}{b.written.length ? ` (wrote ${b.written.map(file).join(", ")})` : ""}</span>
                  <button type="button" className="btn btn-small" disabled={!b.complete || busy} onClick={() => void reviewRestore(b.id)}
                    aria-label={`Review restoring backup ${b.id}`} data-tip="Show what restoring this backup would do. Reads the card only.">Review restore</button>
                </li>
              ))}
            </ul>
          )}
          {restore && (
            <>
              <PlanView plan={restore} title={`Restore ${restore.backup}`} />
              <label className="check confirm">
                <input type="checkbox" id="restore-confirm" checked={restoreOk} onChange={(e) => setRestoreOk(e.target.checked)} />
                I checked the plan: restore backup {restore.backup}
              </label>
              <div className="row">
                <button type="button" className="btn btn-commit" disabled={!restoreOk || busy} onClick={() => void doRestore()}
                  data-tip="Put the backed-up files back (the files replaced now are backed up first).">Restore</button>
              </div>
            </>
          )}
          <div aria-live="polite">{restored && <DoneView done={restored} />}</div>
        </details>
      </div>
    </Modal>
  );
}
