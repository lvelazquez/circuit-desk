// The Sounds view's pages: Synth 1's patch, Synth 2's patch, the four drums' samples and knobs,
// and, when the project carries one, MIDI 1 / 2's CIRCUIT-HACKS own synth (read-only). Shown at
// the head of each page so the switch stays in the same place.
export type SoundPage = 1 | 2 | "drums" | "midi1" | "midi2";

const PAGES: readonly { id: SoundPage; label: string; tip: string }[] = [
  { id: 1, label: "Synth 1", tip: "Edit Synth 1's patch (stored in the project)." },
  { id: 2, label: "Synth 2", tip: "Edit Synth 2's patch (stored in the project)." },
  { id: "drums", label: "Drums", tip: "Each drum's sample, pitch, decay, distortion and EQ (stored in the project)." },
  { id: "midi1", label: "MIDI 1", tip: "MIDI 1's CIRCUIT-HACKS own synth, as the project saved it. Read-only." },
  { id: "midi2", label: "MIDI 2", tip: "MIDI 2's CIRCUIT-HACKS own synth, as the project saved it. Read-only." },
];

/** `ownSynth`: the engine name MIDI 1 / 2 carry in the project, or null; their pages show only when set. */
export function SoundTabs({ page, onPage, ownSynth = [] }: { page: SoundPage; onPage: (p: SoundPage) => void; ownSynth?: readonly (string | null)[] }) {
  const shown = PAGES.filter((s) => (s.id === "midi1" ? !!ownSynth[0] : s.id === "midi2" ? !!ownSynth[1] : true));
  return (
    <div role="group" aria-label="Sound" className="row">
      {shown.map((s) => (
        <button key={s.label} type="button" className="btn" aria-pressed={page === s.id} onClick={() => onPage(s.id)}
          data-tip={s.id === "midi1" || s.id === "midi2" ? `${s.tip} Engine: ${ownSynth[s.id === "midi1" ? 0 : 1]}.` : s.tip}>{s.label}</button>
      ))}
    </div>
  );
}
