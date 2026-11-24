// Help › Keyboard Shortcuts (? or ⌘/): every key the app answers to, by group, with a filter.
// The list is app/electron/shortcuts.ts. Keys that match Ableton Live's say so; where Circuit Desk
// differs, the note says what Live does.
import { useState } from "react";
import { GROUPS, SHORTCUTS, formatKeys, matchesQuery } from "../electron/shortcuts.ts";
import { Modal } from "./ui/Modal.tsx";

const MAC = typeof navigator !== "undefined" && /Mac/.test(navigator.userAgent);

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const groups = GROUPS.map((g) => ({ g, rows: SHORTCUTS.filter((s) => s.group === g && matchesQuery(s, query, MAC)) })).filter((x) => x.rows.length);
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose}>
      <p className="hint">
        {MAC ? "⌘ is Command, ⌥ Option, ⌃ Control, ⇧ Shift." : "Ctrl is Control; ⌘ shortcuts on a Mac are Ctrl here."}{" "}
        “As in Live” marks keys that do the same in Ableton Live; “Live differs” says what Live does instead.
        Tab and Shift+Tab always move focus, and every shortcut here is also a button or menu item.
      </p>
      <label className="shortcuts-filter">Filter
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="e.g. undo, ⌘Z, record"
          data-tip="Shows only the shortcuts whose action, key or place contains every word you type." />
      </label>
      <p className="visually-hidden" aria-live="polite">{groups.reduce((n, x) => n + x.rows.length, 0)} shortcuts shown</p>
      {groups.length === 0 && <p className="empty">No shortcut matches “{query}”.</p>}
      {groups.map(({ g, rows }) => (
        <section key={g} aria-label={g} className="shortcuts-group">
          <h3 className="section-title">{g}</h3>
          <table className="shortcuts">
            <colgroup><col className="shortcuts-col-action" /><col className="shortcuts-col-keys" /><col /></colgroup>
            <tbody>
              {rows.map((s) => (
                <tr key={`${s.group}-${s.action}`}>
                  <th scope="row">{s.action}</th>
                  <td><div className="shortcuts-keys">{s.keys.map((k) => <kbd key={k}>{formatKeys(k, MAC)}</kbd>)}</div></td>
                  <td className="shortcuts-notes">
                    {s.live && <span className="live-tag" data-match={s.live}>{s.live === "same" ? "As in Live" : "Live differs"}</span>}
                    {s.where && <span>{s.where}</span>}
                    {s.note && <span>{s.note}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </Modal>
  );
}
