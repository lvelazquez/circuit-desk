// A pointer gesture in progress (a drag, a marquee, a paint stroke). The live value is in a ref because
// pointer events can arrive before React re-renders: a handler that read stale state would drop a move,
// and the click after it would act on the old state. The state copy only drives drawing.
import { useCallback, useRef, useState, type MutableRefObject } from "react";

export interface Gesture<G> { ref: MutableRefObject<G | null>; state: G | null; set: (g: G | null) => void }

export function useGesture<G>(): Gesture<G> {
  const ref = useRef<G | null>(null);
  const [state, setState] = useState<G | null>(null);
  const set = useCallback((g: G | null): void => { ref.current = g; setState(g); }, []);
  return { ref, state, set };
}

/** Pixels the pointer must travel before a press becomes a drag, so a click is never a tiny move. */
export const DRAG_THRESHOLD = 3;
