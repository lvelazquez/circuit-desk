// Sounds › MIDI 1 / 2: the CIRCUIT-HACKS own synth a project saved for a MIDI track, read-only.
// Engine first, then the knob pages that engine uses and the blocks the record carries (matrix,
// knob assignments, FM, wavetable). The record layout is `partial` (CIRCUIT-HACKS' builder code, not
// a device check of ours), so nothing here is editable; no preview either (not emulated yet).
import { useState, type KeyboardEvent } from "react";
import { listMove } from "./model.ts";
import { SoundTabs, type SoundPage } from "./SoundTabs.tsx";
import { trackStyle } from "./tracks.ts";
import { ErrorState, Loading } from "./ui/States.tsx";
import { useServiceData } from "./ui/useServiceData.ts";

export function OwnSynthView({ projectId, version, track, ownSynth, onPage }: {
  projectId: string;
  version: number;
  track: 1 | 2;
  ownSynth: readonly (string | null)[];
  onPage: (p: SoundPage) => void;
}) {
  const { data, error, loading } = useServiceData("getOwnSynth", [projectId, track], [projectId, track, version]);
  const [pageTitle, setPageTitle] = useState("Engine");
  const head = (
    <div className="row patch-head">
      <SoundTabs page={track === 1 ? "midi1" : "midi2"} onPage={onPage} ownSynth={ownSynth} />
    </div>
  );
  const trackName = track === 1 ? "MIDI 1" : "MIDI 2";
  if (error) return <ErrorState message={error} />;
  if (!data && loading) return <Loading what="the own synth" />;
  if (!data) return <section aria-label={`${trackName} own synth`} className="patch-view">{head}<p className="hint">This project saves no own synth for {trackName}.</p></section>;

  const pages = data.pages;
  const at = Math.max(0, pages.findIndex((p) => p.title === pageTitle));
  const page = pages[at]!;
  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>, i: number): void => {
    const next = listMove(i, e.key, pages.length, true);
    if (next === null) return;
    e.preventDefault();
    setPageTitle(pages[next]!.title);
    document.getElementById(`own-tab-${next}`)?.focus();
  };
  const problems = [
    data.recordState === "bad-sum" && "the record's sum is wrong (the device would not load it)",
    !data.projectSumOk && "the project blocks' sum is wrong",
    data.fm8 === "bad-sum" && "the 8-operator FM record's sum is wrong",
  ].filter((x): x is string => !!x);

  return (
    <section aria-label={`${trackName} own synth`} className="patch-view" style={trackStyle(trackName)}>
      {head}
      <p className="hint" role="note">
        <span className="badge" data-tip={`Layout from ${data.evidence}. Shown read-only: no edits, no preview.`}>Read-only · unverified layout</span>
        {` ${trackName} plays CIRCUIT-HACKS' ${data.engineName} engine${data.name ? `, patch "${data.name}"` : ""}.`}
        {problems.length > 0 && ` Note: ${problems.join("; ")}. The bytes are kept as they are.`}
      </p>

      <div role="tablist" aria-label="Own synth pages" className="patch-tabs">
        {pages.map((p, i) => (
          <button key={p.title} id={`own-tab-${i}`} type="button" role="tab" className="btn btn-small" aria-selected={i === at} aria-controls="own-page"
            tabIndex={i === at ? 0 : -1} onClick={() => setPageTitle(p.title)} onKeyDown={(e) => onTabKey(e, i)}
            data-tip={`The ${p.title} page of the own synth. Left and Right arrows move between pages.`}>{p.title}</button>
        ))}
      </div>

      <div id="own-page" role="tabpanel" aria-labelledby={`own-tab-${at}`} className="patch-page" tabIndex={0}>
        <table className="patch-table">
          <caption className="visually-hidden">{`${trackName} own synth, ${page.title}`}</caption>
          <thead><tr><th scope="col">Parameter</th><th scope="col">Value</th><th scope="col">Stored</th></tr></thead>
          <tbody>
            {page.rows.map((r) => (
              <tr key={`${r.label}-${r.code ?? ""}`} data-tip={r.tip}>
                <th scope="row">{r.label}</th>
                <td>{r.text}</td>
                <td>{typeof r.value === "number" && r.min !== undefined ? `${r.value} (${r.min}…${r.max})` : String(r.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
