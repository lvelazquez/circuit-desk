// Six slots, one per sixth of a step: which sixths of a drum hit sound ("multi"), or where in the step a note
// starts ("single", a radio group). The same control in the Inspector and anywhere a micro-step is edited.
import { useRef, useState, type KeyboardEvent } from "react";
import type { TrackName } from "@circuit-desk/core-service";
import { listMove } from "./model.ts";
import { trackStyle } from "./tracks.ts";

const SLOTS = [1, 2, 3, 4, 5, 6] as const;

export function MicroStrip({ label, tip, lit, onToggle, mode = "multi", track }: {
  label: string; tip: string;
  /** The sixths that are on, 1–6. */
  lit: ReadonlySet<number>;
  /** Called with the sixth that was clicked; "multi" strips never turn the last lit sixth off (the caller is not called). */
  onToggle: (sixth: number) => void;
  mode?: "multi" | "single";
  track?: TrackName;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const [active, setActive] = useState<number>(() => Math.min(...lit, 1));
  const single = mode === "single";
  const press = (k: number): void => { if (!single && lit.has(k) && lit.size === 1) return; onToggle(k); };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, i: number): void => {
    const to = listMove(i, e.key, SLOTS.length, true);
    if (to === null) return;
    e.preventDefault(); setActive(to + 1); refs.current[to]?.focus();
  };
  return (
    <div role={single ? "radiogroup" : "group"} aria-label={label} className="micro-strip" data-tip={tip} style={track ? trackStyle(track) : undefined}>
      {SLOTS.map((k, i) => (
        <button key={k} ref={(el) => { refs.current[i] = el; }} type="button" className="micro-slot" data-lit={lit.has(k)}
          role={single ? "radio" : undefined} aria-checked={single ? lit.has(k) : undefined} aria-pressed={single ? undefined : lit.has(k)}
          aria-label={`Sixth ${k}${!single && lit.has(k) && lit.size === 1 ? ", the only one on" : ""}`}
          tabIndex={k === active ? 0 : -1} onFocus={() => setActive(k)} onKeyDown={(e) => onKeyDown(e, i)} onClick={() => press(k)}>
          {k}
        </button>
      ))}
    </div>
  );
}
