# Command line

npm scripts and the files in `tools/`. Run them from the repository root, after `npm install`, with Node.js 22.18 or later. Pass arguments to a script after `--`.

The **Needs** column:

- **DEVICE** — talks to a connected Circuit Tracks. Read the notes before running it.
- **card** — a copy of an SD card, or files from one. Card copies and projects are your data: never commit them.
- **Live** — Ableton Live.
- **firmware** — a firmware image you supply, and a `circuit-hacks-rc` clone.
- **desktop** — opens an Electron window, so needs a desktop session.

## Build, test and run

| Command | Does | Needs |
|---|---|---|
| `npm test` | Unit tests; those needing local data skip themselves ([variables](../README.md#tests-that-use-local-data)) | |
| `npm run typecheck` | TypeScript checks | |
| `npm run app` | Builds the window and starts the app. It lists MIDI ports; it sends only when you play to one | desktop |
| `npm run app:build` | Builds the window | |
| `npm run app:bundle` | Bundles the main process | |
| `npm run app:dist` | Packages an unsigned arm64 `.dmg` into `release/` | macOS |
| `npm run app:icon` | Redraws `build/icon.svg` and `icon.png` | desktop |
| `npm run app:smoke` | End-to-end checks in the real app, on synthetic data, with a fake card and, after its first load, fake MIDI | desktop |
| `npm run app:reels [-- <out dir>] [--only name]` | Records the README's reels from a synthetic project, muted, with fake MIDI after the first load (default `out/reels`) | desktop, `ffmpeg` |
| `npm run app:shots -- <project.ncs> <out dir> [width height]` | Screenshots of every view; plays the project briefly. Uses a temporary Circuit Desk home | desktop, a project |
| `npm run app:render -- <project.ncs>` | Renders preview audio to your exports folder and prints levels | desktop, a project |

## Projects, exports and servers

| Command | Does | Needs |
|---|---|---|
| `npm run export -- <project.ncs>… [--out dir] [--current] [--repeats N] [--no-arrangement] [--no-instruments]` | MIDI file and Live set, to `~/Circuit Desk/Exports` unless `--out` is given. `--out` is not restricted, and existing files there are overwritten | card, **Live** (12 Suite installed, even for MIDI) |
| `npm run mcp` | The [MCP server](mcp.md) over stdio | |
| `npm run mcp:smoke` | Starts the server and calls read-only tools on a library project. With the app running, the project opens there | card |
| `npm run live:check [-- --push <project.ncs>]` | Lists Producer Pal's tools. **With `--push`, changes the open Live set** | Live with Producer Pal |
| `npm run own-synth -- backup\|list\|restore …` | [Own-synth backup](own-synth-backup.md). Restore writes a local pack copy only, and only with `--yes` | card |
| `npm run survey -- <folder with Tracks/> [report.md]` | Read-only survey of a card's projects; writes the report if named | card |

## Device scripts

These are the scripts that open MIDI ports for a device. Without `--yes` the three that send are dry runs: they list ports and print what they would send. `--fake` uses a simulated Circuit. Read [device-session.md](device-session.md) and [device-transfer.md](device-transfer.md) first. Output goes to `~/Circuit Desk/Device/`. A transfer session stops the device's transport and locks its panel, and the upstream notes report ways it can damage the project loaded in the device's memory ([hazards](device-transfer.md#writing-described-upstream-unverified)).

| Command | Sends | Needs |
|---|---|---|
| `npm run app:device-dump -- fwid [--yes]` | One firmware identity query | **DEVICE** |
| `npm run app:device-dump -- dump <project.ncs> [--yes]` | Two current-patch dump requests; compares with the file | **DEVICE**, a project |
| `npm run app:device-transfer -- list\|get <slot>… [--yes]` | Read-only file transfer requests. Tested only against a simulated Circuit | **DEVICE** |
| `npm run app:device-record -- --input "<audio input>" … [--yes]` | Notes and CC (no SysEx) while recording audio; `--seconds` records only | **DEVICE**, audio interface |
| `npm run app:midi-record -- [seconds] [input name] [out.json]` | Nothing: records what a MIDI input sends | **DEVICE** |
| `npm run app:midi-probe` | Nothing: reports the MIDI ports the app sees | desktop |
| `npm run app:device-smoke` | Nothing: runs the device scripts against fakes | desktop |
| `npm run compare-midi -- <project.ncs> <recording.json>` | Nothing: compares a device recording with a project | a recording |
| `npm run analyse-recording -- <audio.wav> [events.json]` | Nothing: note-by-note analysis of a recording | a recording |

## Tools without an npm script

Run with `node tools/<name>.ts`. The tools behind the npm scripts above are `card-survey.ts` (`survey`), `export.ts`, `own-synth.ts`, `mcp-smoke.ts`, `live-push.ts` (`live:check`), `device-smoke.ts`, `compare-midi.ts` and `analyse-recording.ts`.

| Tool | Does | Needs |
|---|---|---|
| `automation-survey.ts <folder with Tracks/>` | Counts automation changes across projects | card |
| `patch-sweep.ts <Tracks dir>` | Checks the patch format against every patch | card |
| `drum-sweep.ts <Tracks dir>` | Value profile of drum and project settings | card |
| `nova-levels.ts <Tracks dir>` | Peak levels of every synth patch in the preview | card |
| `synth-audit.ts <folder with Tracks/> [--list]` | Loudness of each project's synth parts | card |
| `mix-levels.ts <project.ncs>` | Synth level against drum samples | card (a project in a pack) |
| `patch-show.ts <project.ncs> [1\|2]` or `<bank.cpb> <record>` | Prints a patch's non-default parameters | card |
| `settings-diff.ts <before.ncs> [after.ncs]` | Decodes settings, or compares two saves | card |
| `replay-report.ts "<report folder>"` | Re-renders a sound report and writes `replay.wav` beside it | a sound report |
| `own-levels.ts [--note n] [--velocity v] [--json out]` | Levels of the CIRCUIT-HACKS example patches | |
| `own-compare.ts [--dir d] [--json out]` | Compares the own-synth preview with emulation references | reference renders |
| `components-tables.ts [out dir]` | **Downloads** Novation's wavetables and LFO shapes from the Components website to `~/Circuit Desk/Components-derived/`. Novation's data: never commit it | network, `unzip` |
| `export-params.ts <out.json>` | The patch parameter table, for the sweep tools | |
| `sweep-report.ts <sweep.json> [report.md]` | Summarises a firmware sweep | sweep output |
| `package-app.ts` | What `app:dist` runs | macOS |

`swift tools/iac-online.swift` is different: **it changes a macOS setting**, turning the IAC Driver on. Undo it in Audio MIDI Setup.

`tools/lib/` holds code shared by the tools, with its tests.

## Firmware research

These work only with a firmware image you supply, in emulation; none touches a device. What they produce stays under `~/Circuit Desk/` and is never committed. Several are Python because the emulators they drive are. Set `CT_HACKS` to your `circuit-hacks-rc` clone. See [firmware-oracle.md](firmware-oracle.md), [firmware-boot.md](firmware-boot.md) and [firmware-curves.md](firmware-curves.md); each file's header gives its usage.

| File | Does |
|---|---|
| `firmware/build-dsptool.sh` | Builds the DSP emulator (downloads its sources) |
| `firmware/sweep.py`, `sweep_project_fx.py` | Records which DSP words each parameter changes |
| `firmware/oracle.py`, `oracle_check.py` | Renders audio from the stock DSP code |
| `firmware/boot_trace.py` | Traces the DSP boot setup |
| `firmware/measure-curves.py`, `fit-curves.ts` | Measures and fits the curves |
| `firmware/descriptors.ts` | Prints parameter descriptors from the image |
| `own-golden/render.py`, `fm.py` | Reference renders of the CIRCUIT-HACKS synth. `fm.py` needs `CT_HACKS` to be a **copy** of the clone |
| `masterfx-golden/render.py` | Reference renders of the Master FX |

## Environment variables

| Variable | Default | Sets |
|---|---|---|
| `CIRCUIT_DESK_HOME` | `~/Circuit Desk` | Parent of the folders below |
| `CIRCUIT_DESK_LIBRARY` | `<home>/Card copy` | The library |
| `CIRCUIT_DESK_COPIES` | `<home>/Copies` | Saved copies |
| `CIRCUIT_DESK_EXPORTS` | `<home>/Exports` | Exports |
| `CIRCUIT_DESK_TEMPLATES` | `<home>/Templates` | Templates |
| `CIRCUIT_DESK_PACKS` | `<home>/Packs` | Local pack copies |
| `CIRCUIT_DESK_CARD_BACKUPS` | `<home>/Card backups` | Card backups |
| `CIRCUIT_DESK_COMPONENTS` | `<home>/Components-derived` | Fetched tables |
| `CIRCUIT_DESK_SOCKET` | `<home>/.circuit-desk.sock` | App and MCP link |
| `CIRCUIT_DESK_VOLUMES` | `/Volumes` | Where cards are mounted. For tests: any other value **skips the removable-media check** |
| `CIRCUIT_DESK_LIVE_URL` | `http://localhost:3350/mcp` | Producer Pal's address |
| `CIRCUIT_DESK_OPEN` | | A project for the app to open at start |
| `CIRCUIT_DESK_USER_DATA` | Electron's default | The app's preferences folder |
| `CIRCUIT_DESK_DEV_URL` | | Load the window from a Vite dev server |

Variables used only by tests are in the [README](../README.md#tests-that-use-local-data).
