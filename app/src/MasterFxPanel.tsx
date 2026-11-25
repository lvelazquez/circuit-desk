// CIRCUIT-HACKS' Master FX on the preview, as the Mixer view's second page on the device: the six
// effects, the bottom-row slots and the mechanical gesture, held (momentary) or latched, with their
// knobs. The knobs and slots start from what the project stores; changes here stay here.
import { useEffect, useRef } from "react";
import {
  GESTURE_KNOB_NAMES, LFO_DIVISION_NAMES, PAD_NAMES, SETMAP, SET_KNOB_NAMES, SLOT_COUNT, SLOT_GESTURE, activePads, gestureOn, lfoRate,
} from "@circuit-desk/engine";
import { masterFx, useMasterFx } from "./masterFx.ts";

/** Pads of each knob set, for its heading. */
const SET_NAMES = ["Gater", "Auto-Filter", "Digitise", "Phaser", "Glitch"];
const effectName = (e: number): string => (e === SLOT_GESTURE ? "Gesture" : PAD_NAMES[e]!);

/** A pad that is on while the pointer, Space or Enter holds it; with Shift it latches instead. */
function HoldPad({ label, on, disabled, onDown, onUp }: { label: string; on: boolean; disabled?: boolean; onDown: (latch: boolean) => void; onUp: () => void }) {
  const down = useRef(false);
  const press = (latch: boolean): void => { if (down.current || disabled) return; down.current = true; onDown(latch); };
  const release = (): void => { if (!down.current) return; down.current = false; onUp(); };
  const releaseRef = useRef(release);
  releaseRef.current = release;
  useEffect(() => () => releaseRef.current(), []);
  return (
    <button type="button" className="btn mfx-pad" aria-pressed={on} aria-disabled={disabled || undefined}
      onPointerDown={(e) => { if (e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); press(e.shiftKey); }}
      onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release} onBlur={release}
      onKeyDown={(e) => { if (e.key !== " " && e.key !== "Enter") return; e.preventDefault(); if (!e.repeat) press(e.shiftKey); }}
      onKeyUp={(e) => { if (e.key !== " " && e.key !== "Enter") return; e.preventDefault(); release(); }}>
      {label}
    </button>
  );
}

/** A knob that is heard while it moves. */
function Knob({ label, value, text, onChange }: { label: string; value: number; text?: string; onChange: (v: number) => void }) {
  const shown = text ?? String(value);
  return (
    <label className="slider">
      <span className="slider-label">{label}</span>
      <input type="range" min={0} max={127} step={1} value={value} aria-valuetext={shown} onChange={(e) => onChange(Number(e.target.value))} />
      <output aria-hidden="true">{shown}</output>
    </label>
  );
}

/** The LFO rates of the Auto-Filter and the Phaser: free to the right of the middle, tempo divisions to the left. */
function knobText(set: number, k: number, v: number): string | undefined {
  if (k !== 0 || (set !== 1 && set !== 3)) return undefined;
  const r = lfoRate(v);
  return "free" in r ? `${(r.free / 1000).toFixed(r.free < 1000 ? 2 : 1)} s` : LFO_DIVISION_NAMES[r.division];
}

export function MasterFxPanel() {
  const s = useMasterFx();
  const d = masterFx.dispatch;
  const on = activePads(s);
  // Leaving the view lets go of what is held, as on the device; latched effects stay.
  useEffect(() => () => d({ type: "releaseHeld" }), [d]);
  return (
    <section aria-label="Master FX" className="mfx">
      <h2>Master FX</h2>
      <p className="hint">CIRCUIT-HACKS effects on the preview's whole mix, heard while it plays. Hold a pad (pointer, Space or Enter), or latch it. Knobs and slots start from the project; changes here are not saved.</p>
      <div className="mfx-pads" role="group" aria-label="Effects">
        {PAD_NAMES.map((name, p) => (
          <div key={name} className="mfx-cell">
            <HoldPad label={`${p + 1} ${name}`} on={!!(on & (1 << p))} onDown={(latch) => d({ type: "padDown", pad: p, latch })} onUp={() => d({ type: "padUp", pad: p })} />
            <button type="button" className="btn btn-small" aria-pressed={!!(s.latched & (1 << p))} aria-label={`Latch ${name}`} onClick={() => d({ type: "latch", pad: p })}>Latch</button>
          </div>
        ))}
      </div>
      <div className="mfx-pads" role="group" aria-label="Bottom row">
        {Array.from({ length: SLOT_COUNT }, (_, j) => {
          const slot = s.slots[j] ?? null, pad = 26 + j;
          const latches = !!slot && slot.effect < 5;
          return (
            <div key={pad} className="mfx-cell">
              <HoldPad label={`${pad} ${slot ? effectName(slot.effect) : "empty"}`} disabled={!slot}
                on={!!(s.slotHeld & (1 << j)) || (latches && !!(s.latched & (1 << slot.effect)))}
                onDown={(latch) => d({ type: "slotDown", slot: j, latch })} onUp={() => d({ type: "slotUp", slot: j })} />
              <button type="button" className="btn btn-small" disabled={!latches} aria-pressed={latches && !!(s.latched & (1 << slot.effect))} aria-label={`Latch slot ${pad}`}
                onClick={() => d({ type: "slotDown", slot: j, latch: true })}>Latch</button>
              <select aria-label={`Slot ${pad} plays`} data-tip="Put an effect in this slot with its knobs as they are now. The FX sequencer plays these slots." value={slot?.effect ?? ""}
                onChange={(e) => d({ type: "assign", slot: j, effect: e.target.value === "" ? null : Number(e.target.value) })}>
                <option value="">Nothing</option>
                {PAD_NAMES.map((n, i) => <option key={n} value={i}>{n}</option>)}
                <option value={SLOT_GESTURE}>Gesture</option>
              </select>
            </div>
          );
        })}
        <div className="mfx-cell">
          <HoldPad label="31 Gesture" on={gestureOn(s)} onDown={() => d({ type: "gesture", down: true })} onUp={() => d({ type: "gesture", down: false })} />
          <button type="button" className="btn btn-small" onClick={() => d({ type: "releaseAll" })} data-tip="Pad 8 on the device: everything latched goes off.">Release all</button>
        </div>
      </div>
      <div className="fx-panels">
        {SET_NAMES.map((name, set) => (
          <fieldset key={name} className="fx-panel" data-on={SETMAP.some((x, p) => x === set && on & (1 << p)) || undefined}>
            <legend>{name}</legend>
            {SET_KNOB_NAMES[set]!.map((k, i) => (
              <Knob key={k} label={k} value={s.knobs[set * 4 + i]!} text={knobText(set, i, s.knobs[set * 4 + i]!)} onChange={(v) => d({ type: "knob", set, k: i, value: v })} />
            ))}
            <button type="button" className="btn btn-small" aria-label={`Reset ${name} knobs`} onClick={() => d({ type: "resetSet", set })}>Defaults</button>
          </fieldset>
        ))}
        <fieldset className="fx-panel">
          <legend>Mechanical gesture</legend>
          {GESTURE_KNOB_NAMES.map((k, i) => <Knob key={k} label={k} value={s.gestureKnobs[i]!} onChange={(v) => d({ type: "gestureKnob", k: i, value: v })} />)}
          <button type="button" className="btn btn-small" aria-label="Reset gesture knobs" onClick={() => d({ type: "resetGesture" })}>Defaults</button>
        </fieldset>
        <fieldset className="fx-panel">
          <legend>Master compressor</legend>
          <label data-tip="On the device this is switched on in Advanced Setup, not in the project. The preview's threshold, ratio and times are estimates.">
            <input type="checkbox" checked={s.compressor.on} onChange={(e) => d({ type: "compressor", change: { on: e.target.checked } })} /> On (estimated)
          </label>
          <Knob label="Attack" value={s.compressor.attack} onChange={(v) => d({ type: "compressor", change: { attack: v } })} />
          <Knob label="Release" value={s.compressor.release} onChange={(v) => d({ type: "compressor", change: { release: v } })} />
        </fieldset>
      </div>
    </section>
  );
}
