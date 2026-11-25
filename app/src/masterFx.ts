// The Master FX panel's state, kept outside React so it lasts while other views are on screen and the
// preview engine can read it when it starts. A performance: nothing here is written to a project.
import { useSyncExternalStore } from "react";
import { initialMasterFx, masterFxReduce, type MasterFxAction, type MasterFxState } from "@circuit-desk/engine";

let state: MasterFxState = initialMasterFx();
const listeners = new Set<() => void>();

export const masterFx = {
  get: (): MasterFxState => state,
  dispatch(a: MasterFxAction): void {
    const next = masterFxReduce(state, a);
    if (next === state) return;
    state = next;
    for (const l of listeners) l();
  },
  subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => { listeners.delete(l); };
  },
  /** For an export: what is latched stays, nothing is held. */
  latchedOnly: (): MasterFxState => ({ ...state, held: 0, slotHeld: 0, gestureHeld: false, throwSend: null }),
};

export const useMasterFx = (): MasterFxState => useSyncExternalStore(masterFx.subscribe, masterFx.get);
