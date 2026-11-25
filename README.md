# Circuit Desk

A desktop editor for **Novation Circuit Tracks** projects. Open the `.ncs` files from your SD card, see and edit every track, hear a preview, and export to MIDI or Ableton Live.

Circuit Desk is an independent project. It is not made or endorsed by Novation or Focusrite.

## See it

| | |
|---|---|
| ![Open a project and play it](docs/media/01-play.gif) | ![Edit notes in the piano roll](docs/media/02-edit.gif) |
| **Open a project and play it** | **Edit notes in the piano roll** |
| ![Mixer: levels, pans, sends, mute and solo](docs/media/03-mixer.gif) | ![Change the root: every note track transposes](docs/media/04-project.gif) |
| **Mix: levels, pans, sends, FX** | **Tempo, swing, scale and root** |
| ![Export to MIDI or a Live set, or play out over MIDI](docs/media/05-export.gif) | ![Tooltips on hover and keyboard focus](docs/media/06-tooltips.gif) |
| **Export to MIDI and Ableton Live** | **Every control explains itself** |

Recorded from the real app on a synthetic demo project with `npm run app:reels`.

## Features

- **Circuit-style view.** All 8 tracks, patterns, chains and scenes in a pad grid, with a piano roll, drum editor and inspector.
- **Sequence editing.**
  - Notes: velocity, gate, micro-step offset and probability.
  - Mouse editing in the Editor like a DAW: select and box-select, drag to move notes and drum hits (Alt to copy), resize and trim, a draw tool (B), velocity stems, Cmd+C / X / V / D, with micro-steps drawn as six slots a step. A group edit is one undo.
  - Patterns: length and play direction (forward, reverse, ping-pong, random).
  - Automation lanes, scenes and chains.
  - Record from a MIDI input or the computer keyboard into the playing pattern (overdub or replace), and Capture what you just played into a new pattern. Each take is one undoable edit.
- **Mixer and project settings.**
  - Mixer: levels, pans, reverb and delay sends, the reverb and delay themselves, and sidechains.
  - Project: tempo, swing, scale and root, and drum sounds.
- **Keyboard.** Live-style keys everywhere: Space plays and stops, M turns the computer keyboard on and off, F9 records, ⌘Z / ⇧⌘Z undo and redo, B switches the select and draw tools. Press `?` (or Help › Keyboard Shortcuts, ⌘/) for the full searchable list, which marks the keys that match Ableton Live. The list is `app/electron/shortcuts.ts`, which also builds the menu's accelerators.
- **Undo.** Every edit can be undone.
- **Preview.** An emulation of the Circuit's synth voice with the pack's own samples, with swing, probability and direction applied as the device plays them.
- **MIDI 1 / 2 preview sounds.** Pick a built-in synth (keys, bass, lead, pad, pluck) or one of the pack's synth patches for each MIDI track in Sounds, to compose on them without external gear. It plays from Play, Keys and the preview WAV; it is an app setting, and MIDI out and the project file are unchanged.
- **CIRCUIT-HACKS preview.** With that firmware chosen, MIDI 1 / 2 play an emulation of its own synth (the project's, or one of its example patches: 33 on release builds, 81 on betas), and playback follows its step frequency, dynamics, mutate, play orders, pattern chains and arpeggiator. An example patch can be written into the project as a MIDI track's own synth, or the saved one removed (undoable; saved to copies). Step random-mutate and dynamics play as the release candidates (RC4) read them. Not checked against a device.
- **CIRCUIT-HACKS sequencer editing.** In the Inspector, with that firmware chosen: each step's frequency, random-mutate and dynamics, a pattern's fractal or deconstructed play order, its arpeggiator, and per-pattern chain rules with chain mode and scene repeats, written in the layout the release candidates (RC4 – RC4.16) read; betas from 5.3 and Alpha 7 read mutate and dynamics differently. Undoable, saved to copies. Not checked against a device.
- **Own-synth backup.** Every CIRCUIT-HACKS own-synth patch of a card copy, pack or project folder into one file, and back into a local pack copy or a project (command line and MCP; [`docs/own-synth-backup.md`](docs/own-synth-backup.md)). Not checked against a device.
- **Patch editor.** Synth 1 and 2's patches, page by page as on the device, saved to a copy or exported as `.syx`.
- **MIDI out.** Play a project to the Circuit, to Live or to any MIDI port, with clock.
- **Export.** Multitrack `.mid` and Ableton Live sets, with automation.
- **Download from the device.** A read-only script fetches projects from a Circuit Tracks over USB ([`docs/device-transfer.md`](docs/device-transfer.md)).
- **Live link.** Push a project's clips into a running Live set through the [Producer Pal](https://producer-pal.org) device, then each edit's changed clips about a second later (⇧⌘L; ⌥⌘L pushes once). Not yet tried against a real Live set.
- **MCP server.** An AI assistant can read projects and make edits through the same safe operations as the app.
- **Your files stay as they are.** Save (⌘S) never overwrites a file outside `~/Circuit Desk/Copies`: the first save makes a copy there, and later saves overwrite that copy.
- **Write to card.** File › Write to Card… puts a saved copy into a project slot on the SD card: you review a plan first, the slot's old file is backed up to `~/Circuit Desk/Card backups`, and the written file is read back and compared. Any write can be restored from its backup.
- **Sample import.** The Pack view imports a WAV or AIFF file into one of the pack's 64 sample slots, converted to 48 kHz 16-bit mono, on the card or in a local copy of the pack (`~/Circuit Desk/Packs`), with the same plan, backup and check.

## Status

The `.ncs` format is undocumented. Every field Circuit Desk reads is listed in a registry (`packages/ncs/src/registry.ts`) with its evidence, and each field has a status:

| Status | Meaning |
|---|---|
| `verified` | Confirmed on hardware |
| `partial` | Strong evidence from real projects, not yet confirmed on a device |
| `unknown` | Not decoded |

The app shows which status applies when you edit a field.

Not there yet:
- **Wavetables.** Oscillators 14–29 play placeholder shapes unless you fetch Novation's tables locally with `node tools/components-tables.ts` (saved under `~/Circuit Desk/Components-derived/`, never committed).
- **Patch fields are `partial`.** Patch edits work, but the layout still awaits one device dump to be marked `verified`.
- **Sending edits over USB.** Edits reach the device through the SD card only (File › Write to Card…, with a backup of what it replaces).
- **Platforms.** Only macOS (Apple Silicon) has been built and tested.

## Install

Download the `.dmg` from Releases. The app isn't code-signed, so macOS warns you the first time: right-click the app, choose **Open**, then confirm.

## Build from source

Requirements:
- Node.js 22.18 or later. Node and Electron run the `.ts` sources directly (type stripping), so the code uses erasable TypeScript syntax only.
- macOS on Apple Silicon to build and run the packaged app (`app:dist` targets an arm64 `.dmg`).
- Optional, for the firmware research tools only: Python 3, `cmake`, `ninja`, a C++ compiler and a local clone of [CIRCUIT-HACKS-RC](https://github.com/Ghillermo/CIRCUIT-HACKS-RC) (see [`docs/firmware-oracle.md`](docs/firmware-oracle.md)).

```sh
npm install
npm test            # unit tests
npm run typecheck
npm run app         # build and run the app
npm run app:dist    # package a .dmg into release/
npm run mcp         # the MCP server, over stdio
npm run app:smoke   # end-to-end checks in the real app, on a synthetic project
npm run live:check  # list Producer Pal's tools in the running Live (add -- --push file.ncs to push)
```

### Tests that use local data

Some tests sweep real material that can't be in the repo. Each one is skipped (`describe.skipIf`) when its data is missing, so `npm test` passes on a fresh clone:

| Variable | Default | Used by |
|---|---|---|
| `CIRCUIT_DESK_CARD` | `~/Circuit Desk/Card copy/2026-11-19` (must contain `Tracks/`) | Card sweeps in `packages/ncs`, `patch`, `export` and `engine` |
| `CIRCUIT_HACKS_SD_APP` | `../circuit-hacks-rc/tools/sd_app.html` (a clone next to this repo) | `export/src/upstream.test.ts` (also needs the card) |
| `CIRCUIT_DESK_LIVE_APP` | `/Applications/Ableton Live 12 Suite.app` | `export/src/als.test.ts` |
| `CIRCUIT_DESK_COMPONENTS` | `~/Circuit Desk/Components-derived` | `engine/src/nova/tables.test.ts` |

The app and MCP server read and write under `~/Circuit Desk/` (override with `CIRCUIT_DESK_HOME`; see `packages/core-service/src/paths.ts`). `npm run mcp:smoke` uses the first project it finds in that library.

### Where to start reading

- `packages/ncs/src/project.ts` and `registry.ts`: the lossless file model and what each byte is known to mean.
- `packages/core-service/src/service.ts`: open, edit, undo and save, shared by the app and MCP; `paths.ts` is the write guard.
- `app/electron/main.ts` and `app/src/App.tsx`: the Electron main process and the React window.
- `packages/playback/src/schedule.ts` and `packages/engine/src/engine.ts`: the sequencer and the audio preview.
- [`docs/PLAN.md`](docs/PLAN.md): the working plan and decision log; the other files in `docs/` are format and device notes.

## Layout

| Path | What |
|---|---|
| `packages/ncs` | `.ncs` read and write, the field registry, settings |
| `packages/export` | Arrangement, MIDI and Ableton Live export |
| `packages/playback` | The sequencer schedule |
| `packages/engine` | The Web Audio preview and synth voice |
| `packages/patch` | Synth patches, SysEx, read-only device transfer |
| `packages/live` | Live clip push through Producer Pal's MCP server |
| `packages/core-service` | Projects, edits and undo, shared by the app and MCP |
| `packages/mcp` | MCP server |
| `app` | Electron + React app |
| `tools` | Command-line tools (export, card survey, device checks) |
| `docs` | Working plans, format notes and device-check write-ups |

## Firmware, samples and your data

The repository contains no Novation firmware, factory samples, patches, manuals or user projects. A few synth curves are fitted formulas derived from studying the firmware's behaviour. The tools in `tools/firmware` work only with a firmware image you supply yourself, and never commit what they extract. `tools/components-tables.ts` downloads the wavetables and LFO shapes that Novation's Components web app uses into `~/Circuit Desk/Components-derived/`; that output is Novation's data and stays out of the repo.

## Credits

- **Inspired by [CIRCUIT-HACKS](https://github.com/Ghillermo/CIRCUIT-HACKS-RC)**, the community firmware that showed how much more the Circuit Tracks can do. The format notes build on its reverse-engineering (MIT, © 2026 Ghillermo), in particular its NOTAS notes. Citations such as `NOTAS:1828` point there.
- **Circuit Tracks, Components and Novation** are trademarks of Focusrite Audio Engineering Ltd.

## Licence

[MIT](LICENSE)
