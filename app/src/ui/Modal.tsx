// A modal dialog over the window. Not the native <dialog>: that sits in the browser's top layer,
// above the window's one tooltip (Tooltips.tsx), so its data-tip help would never show. Instead the
// rest of the app is made `inert` while it is open (no focus, no clicks, hidden from screen readers),
// focus moves to the first control inside, Escape closes it, and focus goes back where it was.
// It appears and goes at once (no motion).
import { useEffect, useId, useRef, type ReactNode } from "react";

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const host = box.current?.closest(".modal-backdrop");
    const others = host?.parentElement ? [...host.parentElement.children].filter((el) => el !== host && !el.classList.contains("tooltip")) : [];
    for (const el of others) el.setAttribute("inert", "");
    const first = "button:not(:disabled), select:not(:disabled), input:not(:disabled), [tabindex='0']";
    (box.current?.querySelector<HTMLElement>(`.modal-body :is(${first})`) ?? box.current?.querySelector<HTMLElement>(first))?.focus();
    return () => {
      for (const el of others) el.removeAttribute("inert");
      if (back?.isConnected) back.focus();
    };
  }, []);

  return (
    <div className="modal-backdrop">
      <div ref={box} className="modal" role="dialog" aria-modal="true" aria-labelledby={titleId}
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); close.current(); } }}>
        <div className="modal-head">
          <h2 id={titleId} className="modal-title">{title}</h2>
          <button type="button" className="btn btn-small" onClick={() => close.current()} data-tip="Close without writing anything (Esc).">Close</button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}
