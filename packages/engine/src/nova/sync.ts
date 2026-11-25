/// <reference lib="dom" />
// Port messages reach a worklet on its own time, and an OfflineAudioContext can render everything
// before they do: the notes are then missing from the result. Ask each node before rendering.
import { SYNC, SYNCED } from "./protocol.ts";

/** How long a processor may take to answer, ms, before the render is given up. */
const SYNC_TIMEOUT = 10_000;

/** Resolves once the node's processor has received every message posted to it so far. */
export function syncNode(node: AudioWorkletNode): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the audio worklet did not answer")), SYNC_TIMEOUT);
    node.port.onmessage = (e: MessageEvent<{ type?: string }>) => {
      if (e.data?.type !== SYNCED) return;
      clearTimeout(timer);
      resolve();
    };
    node.port.postMessage({ type: SYNC });
  });
}
