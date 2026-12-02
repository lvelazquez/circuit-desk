# Circuit Desk

A desktop editor for **Novation Circuit Tracks** projects. Open the `.ncs` files from your SD card, see and edit every track, hear a preview, and export to MIDI or Ableton Live.

Circuit Desk is an independent project. It is not made or endorsed by Novation or Focusrite.

The `.ncs` format is undocumented, and parts of the app have never been checked on a device. Read [Status and limitations](#status-and-limitations) before you rely on it, and keep your own copy of your SD card.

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

The [user guide](docs/features.md) describes each of these.

### See and edit a project

- All 8 tracks, patterns, chains and scenes in a Circuit-style pad view.
- Piano roll and drum lanes with mouse and keyboard editing: velocity, gate, micro-steps and probability.
- Pattern length, sync rate and play direction; clear, copy and duplicate patterns.
- Automation lanes, scenes and chains.
- Record from a MIDI input or the computer keyboard, or Capture what you just played.
- Undo and redo for project edits (up to 200 steps).

### Sound

- Mixer: levels, pans, sends, reverb, delay and sidechains; mute and solo for playback.
- Project settings: name, tempo, swing, scale and root.
- Synth 1 and 2 patch editor, with export to `.syx`; drum samples and knobs.
- Pack view: hear the pack's samples and patches, and import WAV or AIFF samples.
- Built-in preview: an emulation of the Circuit's synth voice with the pack's own samples. Its effects are approximations.
- Preview sounds for MIDI 1 and 2, so you can compose on them without external gear.

### Out of the app

- Play to the Circuit, to Live or to any MIDI port, with optional clock.
- Export a multitrack `.mid`, an Ableton Live 12 set, or the preview as a WAV.
- Live link: push clips into a running Live set through [Producer Pal](https://producer-pal.org).
- Write a saved copy into a project slot on the SD card, with a plan, a backup and a read-back; restore any such write.
- Download projects from a Circuit Tracks over USB with a read-only script ([device-transfer](docs/device-transfer.md)).
- [MCP server](docs/mcp.md), so an AI assistant can read and edit projects through the same project service as the app.

### CIRCUIT-HACKS

With the community firmware chosen, the preview plays an emulation of its MIDI 1 / 2 synth, its sequencer features and its Master FX, and some of its data can be edited. See [CIRCUIT-HACKS support](docs/circuit-hacks.md).

## Quick start

### Install

There is no published release yet, so [build from source](#build-from-source). `npm run app:dist` packages a `.dmg` into `release/`. The app is not code-signed, so macOS warns you the first time: right-click the app, choose **Open**, then confirm.

### Build from source

Requirements:

- Node.js 22.18 or later. Node and Electron run the `.ts` sources directly (type stripping), so the code uses erasable TypeScript syntax only.
- macOS on Apple Silicon to build and run the packaged app (`app:dist` targets an arm64 `.dmg`).
- Ableton Live 12 Suite in `/Applications`, only to export Live sets.
- Optional, for the firmware research tools only: Python 3, `cmake`, `ninja`, a C++ compiler and a local clone of [CIRCUIT-HACKS-RC](https://github.com/Ghillermo/CIRCUIT-HACKS-RC) (see [`docs/firmware-oracle.md`](docs/firmware-oracle.md)).

```sh
npm install
npm test            # unit tests
npm run typecheck
npm run app         # build and run the app
npm run app:dist    # package a .dmg into release/
npm run mcp         # the MCP server, over stdio (to configure a client, see docs/mcp.md)
npm run app:smoke   # end-to-end checks in the real app, on a synthetic project
npm run live:check  # list Producer Pal's tools in the running Live (add -- --push file.ncs to push)
```

Every script and tool is listed in [command line](docs/command-line.md), with what each one needs.

### Your projects

Copy your SD card into a folder under `~/Circuit Desk/Card copy/`; the library lists every `.ncs` file below it. You can also open any `.ncs` file with File › Open Project (⌘O). The library shows an error and stays empty until the `Card copy` folder exists.

### Tests that use local data

Some tests sweep real material that can't be in the repo. Each one is skipped (`describe.skipIf`) when its data is missing, so `npm test` passes on a fresh clone:

| Variable | Default | Used by |
|---|---|---|
| `CIRCUIT_DESK_CARD` | `~/Circuit Desk/Card copy/2026-11-19` (must contain `Tracks/`) | Card sweeps in `packages/ncs`, `patch`, `export` and `engine` |
| `CIRCUIT_HACKS_SD_APP` | `../circuit-hacks-rc/tools/sd_app.html` (a clone next to this repo) | `export/src/upstream.test.ts` (also needs the card) and `ncs/src/ownsynth.upstream.test.ts` (which also looks for the clone in parent folders) |
| `CIRCUIT_HACKS_PATCHES` | `../circuit-hacks-rc/docs/patches` (a clone next to this repo) | The upstream example patches in `engine/src/own/synth.test.ts` |
| `CIRCUIT_DESK_LIVE_APP` | `/Applications/Ableton Live 12 Suite.app` | `export/src/als.test.ts` |
| `CIRCUIT_DESK_COMPONENTS` | `~/Circuit Desk/Components-derived` | `engine/src/nova/tables.test.ts` |

Two tests have no variable: `ncs/src/hacksedit.upstream.test.ts` needs Python 3 and a `circuit-hacks-rc` clone in a parent folder, and `engine/src/masterfx/golden.test.ts` needs reference renders in `~/Circuit Desk/Firmware-derived/masterfx-golden/`.

The app and MCP server read and write under `~/Circuit Desk/` (override with `CIRCUIT_DESK_HOME`; see `packages/core-service/src/paths.ts`). `npm run mcp:smoke` uses a project from that library.

## What is and is not written

**Your original files**

- Save (⌘S) never changes a file outside `~/Circuit Desk/Copies`: the first save makes a copy there, and later saves overwrite that copy. It refuses if the copy changed on disk since it was opened.
- Save a Copy, New Project and Save as Template always make new files.

**The SD card**

- Only three actions write to a card: **Write to Card…** (a project), **sample import** (a sample) and **restore** (a backup of either).
- Each is a plan first, which writes nothing. The write needs your confirmation of that plan, and is refused if the card changed since.
- Files that are replaced or removed are first backed up to `~/Circuit Desk/Card backups`. Other files with the same slot number prefix are removed, after backup, and the plan lists them.
- Each file is written through a temporary file, read back and compared. `._*` and `.DS_Store` files that appear during the write are deleted.
- Only `<card>/Tracks/NN_Pack` on a removable volume is accepted, and never pack 00.
- Neither card writes nor sample import have been checked on a real card and device.

**Elsewhere on disk**

- `~/Circuit Desk/`: `Copies` (and `Copy sources`, which records where a copy came from), `Exports`, `Templates`, `Packs` (local pack copies), `Card backups`, and a local socket used by the MCP server.
- Exporting a project again overwrites its previous `.mid`, `.als` and preview `.wav` in `Exports`. `.syx` files, sound reports and own-synth backups are never overwritten.
- App preferences are kept in the app's own data folder.
- Some command-line tools write where you tell them, outside these rules: see [command line](docs/command-line.md).

**The device and other apps**

- The app sends no SysEx. When you choose a MIDI output, playback and Keys send it channel messages (notes, CC) and, if you turn it on, clock.
- Nothing writes to the device's storage over USB. The device scripts that send SysEx send only read requests, and only with `--yes`.
- The Live link and Push to Live **do** change the running Live set: they replace the notes of the clips in the project's rows and delete clips whose pattern became empty.

## Status and limitations

Every field of the stock file that Circuit Desk reads is listed in a registry (`packages/ncs/src/registry.ts`) with its evidence and a status:

| Status | Meaning |
|---|---|
| `verified` | Confirmed on hardware (mostly by the upstream project's editor) |
| `partial` | Strong evidence from real projects or firmware descriptors, not yet confirmed on a device |
| `unknown` | Not decoded; kept byte for byte |

- Notes, drum steps, scenes, chains and the scale root are `verified`. Tempo, swing, scale type, mixer, FX, drum sounds, automation and synth patches are `partial`. Edits to them are allowed and go to copies.
- The patch editor, the drum sounds page and the CIRCUIT-HACKS controls mark unverified data on screen. The Mixer and Project views do not.
- **Patch fields** await one device dump before they can be marked `verified`.
- **Playback rules** are partly assumed: the track order inside a scene, how long a scene lasts, ping-pong's repeated end steps, and the swing curve.
- **Wavetables.** Oscillators 14–29 play stand-in shapes unless you fetch Novation's tables locally with `node tools/components-tables.ts`.
- **Live set export** needs Ableton Live 12 Suite at `/Applications/Ableton Live 12 Suite.app`.
- **Live link** has not been tried against a real Live set.
- **USB download** has been tested only against a simulated Circuit.
- **Card write and sample import** have not been checked on a device.
- **CIRCUIT-HACKS** support has not been checked against a device ([details](docs/circuit-hacks.md)).
- **Sending edits over USB** is not supported. Edits reach the device through the SD card only.
- **Unsaved edits** are kept in memory: the app does not ask before quitting.
- **Platforms.** Only macOS (Apple Silicon) has had the packaged app built and tested. CI runs the typecheck, unit tests and window build on Linux.

## Documentation

| Page | What |
|---|---|
| [User guide](docs/features.md) | The app, view by view and task by task |
| [MCP server](docs/mcp.md) | Setup and every tool |
| [CIRCUIT-HACKS support](docs/circuit-hacks.md) | What each firmware choice previews, edits and preserves |
| [Command line](docs/command-line.md) | npm scripts and `tools/`, and what each needs |
| [Own-synth backup](docs/own-synth-backup.md) | Back up and restore CIRCUIT-HACKS patches |
| [Device transfer](docs/device-transfer.md) | The read-only USB download and its protocol |
| [Documentation index](docs/README.md) | All of the above, plus research and working notes |
| [Contributing](CONTRIBUTING.md) | Setup and ground rules |

### Where to start reading the code

- `packages/ncs/src/project.ts` and `registry.ts`: the lossless file model and what each byte is known to mean.
- `packages/core-service/src/service.ts`: open, edit, undo and save, shared by the app and MCP; `paths.ts` is the write guard and `card.ts` the card safeguards.
- `app/electron/main.ts` and `app/src/App.tsx`: the Electron main process and the React window.
- `packages/playback/src/schedule.ts` and `packages/engine/src/engine.ts`: the sequencer and the audio preview.
- [`docs/PLAN.md`](docs/PLAN.md): the working plan and decision log.

## Layout

| Path | What |
|---|---|
| `packages/ncs` | `.ncs` read and write, the field registry, settings |
| `packages/export` | Arrangement, MIDI and Ableton Live export |
| `packages/playback` | The sequencer schedule and recording |
| `packages/engine` | The Web Audio preview and synth voices |
| `packages/patch` | Synth patches, SysEx, read-only device transfer |
| `packages/live` | Live clip push through Producer Pal's MCP server |
| `packages/core-service` | Projects, edits and undo, card writes; shared by the app and MCP |
| `packages/mcp` | MCP server |
| `app` | Electron + React app |
| `tools` | Command-line tools (export, card survey, device checks, firmware research) |
| `docs` | User documentation, working plans, format notes and device-check write-ups |

## Firmware, samples and your data

The repository contains no Novation firmware, factory samples, patches, manuals or user projects. A few synth curves are fitted formulas derived from studying the firmware's behaviour. The example patches for the CIRCUIT-HACKS synth are that project's own, included under its MIT licence. The tools in `tools/firmware` work only with a firmware image you supply yourself, and never commit what they extract. `tools/components-tables.ts` downloads the wavetables and LFO shapes that Novation's Components web app uses into `~/Circuit Desk/Components-derived/`; that output is Novation's data and stays out of the repo.

**Switching firmware.** File › Switch Firmware… (also under Playback ▾) installs [CIRCUIT-HACKS](https://github.com/Ghillermo/CIRCUIT-HACKS-RC) or goes back to the official firmware. You supply that project's installer (`rc_uploader.html`) and Novation's official `.syx`; neither is part of this repository. The installer runs in its own window and does the patching, checking and sending; Circuit Desk pauses its MIDI output while it is open. Unofficial firmware is at your own risk: back up your SD card first.

## Credits

- **Inspired by [CIRCUIT-HACKS](https://github.com/Ghillermo/CIRCUIT-HACKS-RC)**, the community firmware that showed how much more the Circuit Tracks can do. The format notes build on its reverse-engineering (MIT, © 2026 Ghillermo), in particular its NOTAS notes. Citations such as `NOTAS:1828` point there.
- **Circuit Tracks, Components and Novation** are trademarks of Focusrite Audio Engineering Ltd.

## Licence

[MIT](LICENSE)
