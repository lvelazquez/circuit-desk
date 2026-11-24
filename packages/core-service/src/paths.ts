// Where Circuit Desk reads and writes. Projects, exports and templates go only inside `copies`, `exports`
// and `templates`; the card copy is read-only. Writing to a card (P5) and to local pack copies goes through
// card.ts, behind its own safeguards (plan, backup to `cardBackups`, atomic write, read-back).
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, isAbsolute } from "node:path";

export interface DeskPaths {
  /** Folder searched for projects by default. */
  library: string;
  copies: string;
  exports: string;
  /** User project templates ("Save as Template"). Default: Templates beside the copies folder. */
  templates?: string;
  /** The running app's local socket, which the MCP server uses when it is there. */
  socket: string;
  /** Read-only: Novation Components' tables, by date (tools/components-tables.ts writes them). */
  components?: string;
  /** Where SD cards are mounted (/Volumes). Card tools are off when it is not set. Tests use a temporary folder. */
  volumes?: string;
  /** Backups of every card file replaced or removed (never on the card). */
  cardBackups?: string;
  /** Local pack copies (NN_Pack folders) that samples can be imported into. */
  packs?: string;
}

export function defaultPaths(env: NodeJS.ProcessEnv = process.env): DeskPaths {
  const home = env["CIRCUIT_DESK_HOME"] ?? join(homedir(), "Circuit Desk");
  return {
    library: env["CIRCUIT_DESK_LIBRARY"] ?? join(home, "Card copy"),
    copies: env["CIRCUIT_DESK_COPIES"] ?? join(home, "Copies"),
    exports: env["CIRCUIT_DESK_EXPORTS"] ?? join(home, "Exports"),
    templates: env["CIRCUIT_DESK_TEMPLATES"] ?? join(home, "Templates"),
    socket: env["CIRCUIT_DESK_SOCKET"] ?? join(home, ".circuit-desk.sock"),
    components: env["CIRCUIT_DESK_COMPONENTS"] ?? join(home, "Components-derived"),
    volumes: env["CIRCUIT_DESK_VOLUMES"] ?? "/Volumes",
    cardBackups: env["CIRCUIT_DESK_CARD_BACKUPS"] ?? join(home, "Card backups"),
    packs: env["CIRCUIT_DESK_PACKS"] ?? join(home, "Packs"),
  };
}

/** Resolves symlinks of the longest existing parent, so a link cannot lead a write elsewhere. */
function real(p: string): string {
  let at = resolve(p), rest = "";
  for (;;) {
    try { return join(realpathSync(at), rest); } catch {
      const up = dirname(at);
      if (up === at) return resolve(p);
      rest = join(at.slice(up.length + 1), rest); at = up;
    }
  }
}

export function isInside(child: string, parent: string): boolean {
  const r = relative(real(parent), real(child));
  return r === "" ? false : !r.startsWith("..") && !isAbsolute(r);
}

export class UnsafeWriteError extends Error {
  constructor(path: string, allowed: readonly string[]) {
    super(`refusing to write ${path}: Circuit Desk writes only inside ${allowed.join(" or ")}`);
    this.name = "UnsafeWriteError";
  }
}

export function checkWritable(path: string, roots: readonly string[]): void {
  if (!roots.some((r) => isInside(path, r))) throw new UnsafeWriteError(path, roots);
  // A pack folder on a card copy is never a target, even inside an allowed root.
  if (/(^|[\\/])Tracks[\\/]/.test(path)) throw new UnsafeWriteError(path, roots);
}
