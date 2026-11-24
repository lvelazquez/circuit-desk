// Window-wide keys (globalKeys.ts). Listens in the bubble phase and only when nothing closer handled
// the key, so the grids' own Space and the keyboard player's notes win. The handlers are read from a
// ref, so they always see the current state.
import { useEffect, useRef } from "react";
import { globalKey, INTERACTIVE, type GlobalKey } from "./globalKeys.ts";
import { isFormControl } from "./storage.ts";

export type GlobalHandlers = { [K in GlobalKey]: () => void };

export function useGlobalKeys(handlers: GlobalHandlers): void {
  const current = useRef(handlers);
  current.current = handlers;
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented) return;
      const el = e.target instanceof Element ? e.target : null;
      const found = globalKey(
        { key: e.key, meta: e.metaKey, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, repeat: e.repeat },
        { typing: isFormControl(e.target), interactive: !!el?.closest(INTERACTIVE), modal: !!el?.closest(".modal-backdrop") },
      );
      if (!found) return;
      e.preventDefault();
      current.current[found]();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
