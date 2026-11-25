// A name shown as text that is edited where it stands: double-click, Enter, Space or F2 opens a field;
// Enter or leaving it commits (one undoable rename), Escape keeps the old name.
import { useLayoutEffect, useRef, useState } from "react";
import { printableAscii } from "./TextField.tsx";

/** The device's name field holds up to 32 plain characters. */
const NAME_LENGTH = 32;

export function NameField({ value, label, onCommit, onClose }: {
  value: string; label: string; onCommit: (name: string) => void;
  /** `byKey`: closed with Enter or Escape, so focus should return to what opened the field. */
  onClose: (byKey: boolean) => void;
}) {
  const [text, setText] = useState(value);
  // Closing by key unmounts the field, which can also blur it: commit only once.
  const done = useRef(false);
  // Selected by hand: autoFocus fires no focus event in a window that is not in front.
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { field.current?.focus(); field.current?.select(); }, []);
  const close = (save: boolean, byKey: boolean): void => {
    if (done.current) return;
    done.current = true;
    const name = text.trim();
    if (save && name && name !== value && printableAscii(name)) onCommit(name);
    onClose(byKey);
  };
  return (
    <input ref={field} type="text" className="name-field" aria-label={label} value={text} maxLength={NAME_LENGTH} aria-invalid={!printableAscii(text)}
      data-tip="Up to 32 plain characters. Enter keeps the new name; Esc cancels."
      onChange={(e) => setText(e.target.value)} onBlur={() => close(true, false)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        close(e.key === "Enter", true);
      }} />
  );
}

export function InlineName({ value, label, tip, onCommit }: { value: string; label: string; tip: string; onCommit: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  if (editing) {
    return <NameField value={value} label={label} onCommit={onCommit}
      onClose={(byKey) => { setEditing(false); if (byKey) window.setTimeout(() => button.current?.focus()); }} />;
  }
  return (
    <button ref={button} type="button" className="inline-name" aria-label={`${label}: ${value}. Rename`} data-tip={tip}
      onDoubleClick={() => setEditing(true)}
      // detail 0: activated from the keyboard (Enter or Space); a single mouse click does nothing.
      onClick={(e) => { if (e.detail === 0) setEditing(true); }}
      onKeyDown={(e) => { if (e.key === "F2") { e.preventDefault(); setEditing(true); } }}>{value || "Untitled"}</button>
  );
}
