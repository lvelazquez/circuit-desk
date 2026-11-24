// The Live link in the window: its status (from the service in the main process, which tells the
// window when it changes), the on/off toggle (⇧⌘L) and a one-off push (⌥⌘L). The pushing itself
// happens in the main process: edits made while the link is on are pushed there, debounced.
import { useCallback, useEffect, useState } from "react";
import { call } from "./desk.ts";
import type { Status } from "./hooks.ts";

export type LiveStatus = Awaited<ReturnType<typeof call<"liveStatus">>>;

/** The few words the toolbar shows for each state; the full sentence is in the tooltip. */
export const LIVE_SHORT: Record<LiveStatus["state"], string> = {
  off: "off",
  connecting: "connecting…",
  connected: "connected",
  "live-not-running": "Live not running",
  "producer-pal-not-found": "Producer Pal not found",
  error: "error",
};

export interface LiveLinkControl {
  status: LiveStatus | null;
  /** Whether the link follows the open project. */
  on: boolean;
  busy: boolean;
  toggle: () => Promise<void>;
  push: () => Promise<void>;
  refresh: () => void;
}

export function useLiveLink(projectId: string | null, setStatus: (s: Status) => void, fail: (e: unknown) => void): LiveLinkControl {
  const [status, setLive] = useState<LiveStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(() => { void call("liveStatus").then(setLive, fail); }, [fail]);
  useEffect(refresh, [refresh]);

  const on = status?.project !== null && status?.project !== undefined;
  const report = useCallback((s: LiveStatus, verb: string) => {
    setLive(s);
    const problem = s.state !== "connected" && s.state !== "off";
    setStatus({ text: problem ? s.message : `${verb} ${s.message}${s.notes.length ? ` Note: ${s.notes.join("; ")}.` : ""}`, error: problem });
  }, [setStatus]);

  // Another project opened while the link is on: the link follows it.
  useEffect(() => {
    if (!projectId || !status?.project || status.project === projectId) return;
    void call("setLiveLink", projectId, true).then((s) => report(s, "Live link now follows this project."), fail);
  }, [projectId, status?.project, report, fail]);

  const toggle = useCallback(async () => {
    if (busy || (!projectId && !on)) return;
    setBusy(true);
    try {
      const s = await call("setLiveLink", projectId ?? "", !on);
      report(s, on ? "Live link off." : "Live link on.");
    } catch (e) { fail(e); } finally { setBusy(false); }
  }, [busy, projectId, on, report, fail]);

  const push = useCallback(async () => {
    if (busy || !projectId) return;
    setBusy(true);
    try { report(await call("pushToLive", projectId), "Pushed to Live."); } catch (e) { fail(e); } finally { setBusy(false); }
  }, [busy, projectId, report, fail]);

  return { status, on, busy, toggle, push, refresh };
}
