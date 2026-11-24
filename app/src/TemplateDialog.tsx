// File › New Project from Template… and File › Save as Template…: a small modal dialog (native
// <dialog>, so focus stays inside and Escape cancels). New projects are written as new files in the
// copies folder and opened; templates go to ~/Circuit Desk/Templates. Neither ever writes to a card.
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { TemplateOut } from "@circuit-desk/core-service";
import { call } from "./desk.ts";
import { printableAscii } from "./ui/TextField.tsx";

export type TemplateDialogKind = "new" | "save";

/** What a file name may hold (core-service fileStem): letters, digits, spaces and . ( ) + - _. */
const plainName = (t: string): boolean => /^[\w .()+-]+$/.test(t) && !t.startsWith(".");

export function TemplateDialog({ kind, projectId, projectName, onCreated, onSaved, onClose }: {
  kind: TemplateDialogKind;
  projectId: string | null;
  projectName: string;
  /** A new project was made and opened in the service. */
  onCreated: (id: string, path: string) => void;
  onSaved: (name: string, path: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [templates, setTemplates] = useState<TemplateOut[]>([]);
  const [template, setTemplate] = useState("Blank");
  const [name, setName] = useState(kind === "new" ? "New project" : projectName.trim());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    if (kind === "new") void call("listTemplates").then(setTemplates, (e: unknown) => setError((e as Error).message));
  }, [kind]);

  const t = name.trim();
  const ok = t.length > 0 && plainName(t) && (kind === "save" || (t.length <= 32 && printableAscii(t)));
  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!ok || busy) return;
    setBusy(true); setError(null);
    try {
      if (kind === "new") { const r = await call("newProject", template, t); onCreated(r.id, r.path); }
      else if (projectId) { const r = await call("saveTemplate", projectId, t); onSaved(r.name, r.path); }
      ref.current?.close();
    } catch (err) { setError((err as Error).message); setBusy(false); }
  };

  const nameTip = kind === "new"
    ? "The new project's name (up to 32 letters, digits, spaces or . ( ) + - _), also its file name in Copies. An existing file is never overwritten: a number is added."
    : "The template's name (letters, digits, spaces or . ( ) + - _). It is saved in ~/Circuit Desk/Templates, with the project's edits; an existing template is never overwritten.";
  return (
    <dialog ref={ref} className="template-dialog" aria-labelledby={titleId} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)}>
        <h2 id={titleId}>{kind === "new" ? "New project from template" : "Save as template"}</h2>
        {kind === "new" && (
          <label>Template
            <select id="template-choice" value={template} onChange={(e) => setTemplate(e.target.value)}
              data-tip="Blank: an empty project with a new device project's defaults (120 BPM, no notes). Your templates are the projects you saved with File › Save as Template.">
              {(templates.length ? templates : [{ name: "Blank", builtIn: true, path: null }]).map((x) => (
                <option key={x.name} value={x.name}>{x.builtIn ? `${x.name} (built in)` : x.name}</option>
              ))}
            </select>
          </label>
        )}
        <label>{kind === "new" ? "Project name" : "Template name"}
          <input id="template-name" type="text" value={name} maxLength={kind === "new" ? 32 : 64} aria-invalid={!ok} required
            onChange={(e) => setName(e.target.value)} data-tip={nameTip} />
        </label>
        {error && <p role="alert" className="dialog-error">{error}</p>}
        <div className="row dialog-actions">
          <button type="button" className="btn" onClick={() => ref.current?.close()} data-tip="Close without making anything (Escape).">Cancel</button>
          <button type="submit" className="btn" disabled={!ok || busy || (kind === "save" && !projectId)}
            data-tip={kind === "new" ? "Make the project as a new file in ~/Circuit Desk/Copies and open it. Nothing is written to a card." : "Save this project, with its edits, as a template."}>
            {kind === "new" ? "Create" : "Save template"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
