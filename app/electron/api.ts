// The bridge between the app window and the project service in the main process. Shared by both
// sides; the window imports only types and the method list from here.
import type { ProjectService, ServiceMethod } from "@circuit-desk/core-service";

/** The service methods the window may call: the same list the local socket serves (core-service rpc.ts). */
export type DeskMethod = ServiceMethod;
export type DeskService = Pick<ProjectService, DeskMethod>;

export type DeskResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** Commands from the app menu; the window decides what each means where focus is. */
/** The views in menu order: View › 1–7 (⌘1–⌘7). Kept in step with app/src/views.ts. */
export const MENU_VIEWS = ["Circuit", "Editor", "Scenes", "Sounds", "Mixer", "Pack", "Project"] as const;
export type MenuCommand = "undo" | "redo" | "open" | "save" | "save-copy" | "new-project" | "save-template" | "export-midi" | "export-als" | "play" | "changed" | "export-audio" | "capture" | "export-syx" | "write-card"
  | `view-${1 | 2 | 3 | 4 | 5 | 6 | 7}` | "next-view" | "prev-view" | "toggle-keys" | "toggle-follow" | "record" | "capture-pattern"
  | "toggle-live" | "push-live" | "live-status" | "show-shortcuts" | "installer-opened" | "installer-closed";

export interface DeskBridge {
  call(method: DeskMethod, args: unknown[]): Promise<DeskResult<unknown>>;
  /** Shows the open dialog; resolves to the chosen .ncs path, or null. */
  pickProject(): Promise<string | null>;
  /** Shows the open dialog for a WAV or AIFF file (sample import); resolves to its path, or null. */
  pickAudio(): Promise<string | null>;
  /** Shows a file in Finder. Only paths the service wrote are accepted. */
  reveal(path: string): Promise<void>;
  onMenu(callback: (command: MenuCommand) => void): () => void;
  /** Asks, then opens CIRCUIT-HACKS' firmware installer in its own window. */
  switchFirmware(): Promise<void>;
  /** Whether that window is open (a reloaded app window asks). */
  installerOpen(): Promise<boolean>;
}
