// The Master FX pads as a performance: what is held, latched, assigned to the bottom row and set on
// the knobs. A pure reducer, so the panel and the tests share one set of rules; nothing here is
// written to a project. Semantics from the RC4.x ARM code (circuit-hacks-rc, MIT, (c) 2026
// Ghillermo): top pads tools/build_sc17.py:762-780 (c_gpress / c_grel), bottom slots :1661-1900
// (slots_code), Glitch sources use_glitch3, delay throw tools/throw.py:70-80, pad 8 c_clrall.
import { DEFAULT_GESTURE, DEFAULT_KNOBS, PAD_DIGITISE, PAD_GLITCH, SETMAP, SET_DIGITISE } from "./params.ts";

/** Bottom-row slots the app has: pads 26–30 (0–4). Pad 31 is the mechanical gesture. */
export const SLOT_COUNT = 5;
/** A slot's effect: a top pad 0–5, or the mechanical gesture. */
export const SLOT_GESTURE = 7;

export interface FxSlot { effect: number; knobs: number[] }

export interface MasterFxState {
  /** Five sets × K1–K4. */
  knobs: number[];
  gestureKnobs: number[];
  /** Pads 26–30; null = nothing assigned. */
  slots: (FxSlot | null)[];
  /** Bits of pads 1–6. */
  held: number;
  latched: number;
  /** Bits of slots 0–4. */
  slotHeld: number;
  gestureHeld: boolean;
  /** Digitise held by hand: every track's delay send is this until it is let go. */
  throwSend: number | null;
  /** The stock master compressor: on is a device setting; attack and release come with the project. */
  compressor: { on: boolean; attack: number; release: number };
}

/** What a project (and the mod's block in it) stores of Master FX. */
export interface StoredMasterFx {
  knobs: readonly number[] | null;
  compressorAttack: number | null;
  compressorRelease: number | null;
  slots: readonly (FxSlot | null)[] | null;
  gestureKnobs: readonly number[] | null;
}

export type MasterFxAction =
  | { type: "load"; stored: StoredMasterFx | null }
  | { type: "padDown"; pad: number; latch?: boolean }
  | { type: "padUp"; pad: number }
  | { type: "latch"; pad: number }
  | { type: "slotDown"; slot: number; latch?: boolean }
  | { type: "slotUp"; slot: number }
  | { type: "gesture"; down: boolean }
  | { type: "assign"; slot: number; effect: number | null }
  | { type: "knob"; set: number; k: number; value: number }
  | { type: "gestureKnob"; k: number; value: number }
  | { type: "resetSet"; set: number }
  | { type: "resetGesture" }
  | { type: "releaseHeld" }
  | { type: "releaseAll" }
  | { type: "compressor"; change: Partial<MasterFxState["compressor"]> };

export function initialMasterFx(stored: StoredMasterFx | null = null): MasterFxState {
  return {
    knobs: [...(stored?.knobs ?? DEFAULT_KNOBS)],
    gestureKnobs: [...(stored?.gestureKnobs ?? DEFAULT_GESTURE)],
    slots: Array.from({ length: SLOT_COUNT }, (_, j) => {
      const s = stored?.slots?.[j] ?? null;
      return s ? { effect: s.effect, knobs: [...s.knobs] } : null;
    }),
    held: 0, latched: 0, slotHeld: 0, gestureHeld: false, throwSend: null,
    // The stock keeps attack and release at 0 until something sets them (tools/compkn.py:8).
    compressor: { on: false, attack: stored?.compressorAttack ?? 0, release: stored?.compressorRelease ?? 0 },
  };
}

const clamp = (v: number): number => Math.max(0, Math.min(127, Math.round(v)));
const withSet = (knobs: readonly number[], set: number, values: readonly number[]): number[] => {
  const out = [...knobs];
  values.forEach((v, k) => { out[set * 4 + k] = v; });
  return out;
};

/** A slot's copy of the knobs becomes the effect's live knobs (build_sc17.py c_sload). */
function loadSlot(s: MasterFxState, j: number): MasterFxState {
  const slot = s.slots[j];
  if (!slot || slot.effect === SLOT_GESTURE) return s;
  return { ...s, knobs: withSet(s.knobs, SETMAP[slot.effect]!, slot.knobs) };
}

/** The effects on, as bits of pads 1–6: held, latched, and those of the held slots. */
export function activePads(s: MasterFxState): number {
  let bits = s.held | s.latched;
  s.slots.forEach((slot, j) => { if (slot && slot.effect <= PAD_GLITCH && s.slotHeld & (1 << j)) bits |= 1 << slot.effect; });
  return bits;
}

export const gestureOn = (s: MasterFxState): boolean => s.gestureHeld || s.slots.some((slot, j) => slot?.effect === SLOT_GESTURE && !!(s.slotHeld & (1 << j)));

export function masterFxReduce(s: MasterFxState, a: MasterFxAction): MasterFxState {
  switch (a.type) {
    case "load": return { ...initialMasterFx(a.stored), compressor: { ...initialMasterFx(a.stored).compressor, on: s.compressor.on } };
    case "padDown": {
      const bit = 1 << a.pad;
      if (a.latch) return { ...s, latched: s.latched ^ bit };
      // A tap on a latched effect switches it off.
      if (s.latched & bit) return { ...s, latched: s.latched & ~bit };
      const throwK = s.knobs[SET_DIGITISE * 4 + 2]!;
      return { ...s, held: s.held | bit, ...(a.pad === PAD_DIGITISE && throwK > 0 ? { throwSend: throwK } : {}) };
    }
    case "padUp": return { ...s, held: s.held & ~(1 << a.pad), ...(a.pad === PAD_DIGITISE ? { throwSend: null } : {}) };
    case "latch": return { ...s, latched: s.latched ^ (1 << a.pad) };
    case "slotDown": {
      const slot = s.slots[a.slot];
      if (!slot) return s;
      const loaded = loadSlot(s, a.slot), jbit = 1 << a.slot;
      // The Glitch and the gesture play while their slot is held: no latch.
      if (slot.effect < PAD_GLITCH) {
        const bit = 1 << slot.effect;
        if (a.latch) return { ...loaded, latched: loaded.latched ^ bit };
        if (loaded.latched & bit) return { ...loaded, latched: loaded.latched & ~bit };
      }
      return { ...loaded, slotHeld: loaded.slotHeld | jbit };
    }
    case "slotUp": {
      const next = { ...s, slotHeld: s.slotHeld & ~(1 << a.slot) };
      if (s.slots[a.slot]?.effect !== PAD_GLITCH) return next;
      // Another Glitch slot still held plays on with its own knobs (use_glitch3).
      const other = next.slots.findIndex((x, j) => x?.effect === PAD_GLITCH && !!(next.slotHeld & (1 << j)));
      return other < 0 ? next : loadSlot(next, other);
    }
    case "gesture": return { ...s, gestureHeld: a.down };
    case "assign": {
      const slots = [...s.slots];
      slots[a.slot] = a.effect === null ? null : {
        effect: a.effect,
        knobs: a.effect === SLOT_GESTURE ? [...s.gestureKnobs] : s.knobs.slice(SETMAP[a.effect]! * 4, SETMAP[a.effect]! * 4 + 4),
      };
      return { ...s, slots, slotHeld: s.slotHeld & ~(1 << a.slot) };
    }
    case "knob": {
      const knobs = [...s.knobs];
      knobs[a.set * 4 + a.k] = clamp(a.value);
      return { ...s, knobs };
    }
    case "gestureKnob": return { ...s, gestureKnobs: s.gestureKnobs.map((v, k) => (k === a.k ? clamp(a.value) : v)) };
    case "resetSet": return { ...s, knobs: withSet(s.knobs, a.set, DEFAULT_KNOBS.slice(a.set * 4, a.set * 4 + 4)) };
    case "resetGesture": return { ...s, gestureKnobs: [...DEFAULT_GESTURE] };
    case "releaseHeld": return { ...s, held: 0, slotHeld: 0, gestureHeld: false, throwSend: null };
    // Pad 8: everything latched off.
    case "releaseAll": return { ...s, latched: 0, held: 0, slotHeld: 0, gestureHeld: false, throwSend: null };
    case "compressor": return { ...s, compressor: { ...s.compressor, ...a.change } };
  }
}
