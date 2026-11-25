// The project library: the card copy's projects grouped by pack, each with its slot number, then the
// app's Copies (new projects and saved copies); the open one marked (and whether it has unsaved
// edits). Search filters by project, pack or file name. Search and scroll position are kept while the
// library is hidden. Double-click (or F2) on the open project renames it. Each pack folds away
// (remembered between launches; a search shows every match). The header stays put while the list
// scrolls: new, open, collapse or expand all folders, and close.
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Listing } from "./desk.ts";
import { remember, remembered } from "./storage.ts";
import { NameField } from "./ui/InlineName.tsx";

export interface LibraryPlace { query: string; top: number }

const CLOSED_KEY = "circuit-desk.library.collapsed";
const closedPacks = (): Set<string> => {
  try {
    const v: unknown = JSON.parse(remembered(CLOSED_KEY) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch { return new Set(); }
};

/** Header icons, on the same 16 grid as the toolbar's. */
const ICONS = {
  new: "M8 3.5v9M3.5 8h9",
  open: "M2 12.5v-9h4l1.5 2H14v7z",
  collapse: "M4.5 3 8 6.5 11.5 3M4.5 13 8 9.5l3.5 3.5",
  expand: "M4.5 6.5 8 3l3.5 3.5M4.5 9.5 8 13l3.5-3.5",
  close: "M4 4l8 8M12 4l-8 8",
} as const;

function IconButton({ icon, label, tip, disabled, onClick }: { icon: keyof typeof ICONS; label: string; tip: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="btn btn-icon btn-small" aria-label={label} data-tip={tip} disabled={disabled} onClick={onClick}>
      <svg className="icon" viewBox="0 0 16 16" aria-hidden="true"><path d={ICONS[icon]} /></svg>
    </button>
  );
}

/** The slot on the device: the number in the file name (Session07.ncs → "07"), if any. */
const slotOf = (file: string): string | null => /(\d+)/.exec(file)?.[1]?.padStart(2, "0") ?? null;
/** "01_Smoke" → "Smoke": the number prefix is the pack's folder order, kept in the tooltip. */
/** The group listCopies gives the copies folder. */
const COPIES = "Copies";
const packName = (pack: string): string => pack.replace(/^\d+[_ -]+/, "") || pack;

export function Library({ items, current, edited, openName, place, onOpen, onRename, onNew, onOpenFile, onClose }: {
  items: readonly Listing[]; current: string | null; edited: boolean;
  /** The open project's name, which a rename changes before its file does. */
  openName: string | null;
  /** Written as the user searches and scrolls; read when the library is shown again. */
  place: LibraryPlace;
  onOpen: (path: string) => void; onRename: (name: string) => void;
  onNew: () => void; onOpenFile: () => void; onClose: () => void;
}) {
  const [query, setQueryState] = useState(place.query);
  const setQuery = (q: string): void => { place.query = q; setQueryState(q); };
  const [renaming, setRenaming] = useState(false);
  const [closed, setClosedState] = useState(closedPacks);
  const setClosed = (next: Set<string>): void => { setClosedState(next); remember(CLOSED_KEY, JSON.stringify([...next])); };
  const toggle = (pack: string): void => {
    const next = new Set(closed);
    if (!next.delete(pack)) next.add(pack);
    setClosed(next);
  };
  const nav = useRef<HTMLElement>(null);
  // The list can arrive after the first render: restore once there is something to scroll.
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (restored.current || !nav.current || items.length === 0) return;
    nav.current.scrollTop = place.top;
    restored.current = true;
  }, [items, place]);
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const m = new Map<string, Listing[]>();
    for (const it of items) {
      if (it.problem) continue;
      if (q && !`${it.name} ${it.pack} ${it.file}`.toLowerCase().includes(q)) continue;
      m.set(it.pack, [...(m.get(it.pack) ?? []), it]);
    }
    return [...m];
  }, [items, query]);
  return (
    <nav ref={nav} className="panel library" aria-label="Projects" id="library" onScroll={(e) => { if (restored.current) place.top = e.currentTarget.scrollTop; }}>
      <div className="library-head">
        <div className="library-bar">
          <h2 id="library-title">Library</h2>
          <IconButton icon="new" label="New project" tip="New project from a template (⌘N)." onClick={onNew} />
          <IconButton icon="open" label="Open project" tip="Open a project file (⌘O)." onClick={onOpenFile} />
          <IconButton icon="collapse" label="Collapse all folders" tip="Collapse all folders." disabled={!!query} onClick={() => setClosed(new Set(items.map((i) => i.pack)))} />
          <IconButton icon="expand" label="Expand all folders" tip="Expand all folders." disabled={!!query} onClick={() => setClosed(new Set())} />
          <IconButton icon="close" label="Close projects panel" tip="Close the panel. The Projects icon in the toolbar brings it back." onClick={onClose} />
        </div>
        <label className="visually-hidden" htmlFor="library-search">Search projects</label>
        <input id="library-search" type="search" placeholder="Search projects" value={query} onChange={(e) => setQuery(e.target.value)} data-tip="Filter the library by project, pack or file name." />
      </div>
      {groups.length === 0 && <p className="hint">{query ? "No projects match." : "No projects. Use File › Open Project…"}</p>}
      {groups.map(([pack, list], g) => {
        // A search opens every folder it matched in.
        const shown = !!query.trim() || !closed.has(pack);
        return (
        <section key={pack} aria-label={packName(pack)}>
          <h3 className="pack">
            <button type="button" aria-expanded={shown} aria-controls={`library-pack-${g}`} disabled={!!query.trim()} data-tip={`Pack folder ${pack}`} onClick={() => toggle(pack)}>
              <svg className="icon chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" /></svg>
              <span className="lib-name">{packName(pack)}</span>
              <span>{list.length}</span>
            </button>
          </h3>
          <ul id={`library-pack-${g}`} hidden={!shown}>
            {list.map((it) => {
              // The app's own copies (new projects, saved copies) have no device slot.
              const open = it.path === current, slot = it.pack === COPIES ? null : slotOf(it.file);
              return (
                <li key={it.path}>
                  {open && renaming && openName !== null
                    ? <NameField value={openName} label="Project name" onCommit={onRename} onClose={(byKey) => {
                      setRenaming(false);
                      if (byKey) window.setTimeout(() => nav.current?.querySelector<HTMLElement>("[aria-current=true]")?.focus());
                    }} />
                    : <button type="button" aria-current={open} onClick={() => onOpen(it.path)}
                    onDoubleClick={() => { if (open) setRenaming(true); }}
                    onKeyDown={(e) => { if (open && e.key === "F2") { e.preventDefault(); setRenaming(true); } }}
                    data-tip={open ? `${it.file}. Double-click or press F2 to rename.` : `Open ${it.file}. Edits stay in the app (with undo) until you save (⌘S).`}>
                    {slot && <span className="slot" aria-label={`slot ${slot},`}>{slot}</span>}
                    <span className="lib-name">{(open ? openName : null) || it.name || it.file}</span>
                    {open && edited && <span className="lib-mark" aria-label=", unsaved" data-tip="Has unsaved edits.">●</span>}
                  </button>}
                </li>
              );
            })}
          </ul>
        </section>
        );
      })}
    </nav>
  );
}
