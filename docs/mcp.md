# MCP server

The MCP server gives an AI assistant the app's project service as tools: read, edit, export and, with a plan and a token, write to a card. It speaks MCP over stdio and runs from the source checkout; the packaged app does not include it. Source: [`packages/mcp/src/server.ts`](../packages/mcp/src/server.ts).

## Run and configure

Install the dependencies once (`npm install`), then point your client at the entry point with Node.js 22.18 or later. Use `node` directly: `npm run mcp` prints npm's own lines to stdout, which carries the protocol.

Claude Code:

```sh
claude mcp add circuit-desk -- node /path/to/circuit-desk/packages/mcp/src/main.ts
```

Clients configured with JSON:

```json
{
  "mcpServers": {
    "circuit-desk": {
      "command": "node",
      "args": ["/path/to/circuit-desk/packages/mcp/src/main.ts"]
    }
  }
}
```

`npm run mcp:smoke` starts the server and calls a few read-only tools on a project from your library.

### Settings

The server uses the same `CIRCUIT_DESK_*` environment variables as the app ([command line](command-line.md#environment-variables)). By default everything is under `~/Circuit Desk/`.

### With or without the app

- **App running:** the server connects to it through a local socket (readable by your user only). Tools act on the projects open in the app, edits appear in the window, and undo history is shared. The app's folders apply.
- **App not running:** the server works on the files itself.

The `connection` tool says which. Project ids belong to whichever side opened the project, so open projects again if the app starts or quits during a session. Pass absolute file paths.

The firmware choice starts as `official` in a server working on files. A choice made with the `firmware` tool lasts for that session; the app saves only choices made in its own window.

## Conventions

- Steps 1–32, patterns 1–8, scenes 1–16, as on the device. Card project and sample slots are 0–63 (the file's number prefix). Patch banks are 0–63 and records 0–7. Own-synth slots are 0–127.
- Tracks: `Synth 1`, `Synth 2`, `MIDI 1`, `MIDI 2`, `Drum 1` to `Drum 4`.
- Stored notes are relative to the project's scale root.

## What writes where

| Mark | Meaning |
|---|---|
| read | Changes nothing |
| edit | Changes the open project in memory; `undo` reverts it. Nothing is on disk until `save_copy` |
| session | Changes server or app state, not a project file |
| disk | Writes files on this computer |
| card | Writes to a mounted SD card (or a local pack copy) |
| Live | Changes the running Ableton Live set |

**Confirmed writes.** `card_write`, `sample_import`, `card_restore` and `own_synth_restore` need `confirm: true` and the `token` returned by the matching `*_plan` tool. The token fingerprints the plan, so the write is refused if the files changed. The server cannot know whether a person read the plan: the assistant is instructed to show it and ask first, and your client's tool approval is where you check.

Other tools need no confirmation. There is no tool that saves over a project file. Card writes and sample import have not been checked on a real card and device.

## Tools

### Connection and projects

| Tool | Writes | Does |
|---|---|---|
| `connection` | read | Whether tools use the running app or the files |
| `list_projects` | read | `.ncs` projects in a folder (default: the library) |
| `open_project` | session | Opens a file and returns its id and summary |
| `list_open_projects` | read | Open projects and their edit counts |
| `get_project` | read | Summary of an open project |
| `close_project` | session | Closes a project; **unsaved edits are lost**, including one open in the app |
| `firmware` | session | Reads or chooses the firmware (`official`, `circuit-hacks`, `circuit-hacks-beta`) |

### Patterns, steps and automation

| Tool | Writes | Does |
|---|---|---|
| `get_pattern` | read | Steps with notes or hits, and pattern settings |
| `set_steps` | edit | Replaces the notes of listed Synth or MIDI steps |
| `set_drum_steps` | edit | Sets listed drum steps (velocity 0 removes a hit) |
| `apply_edits` | edit | Several note and drum edits as one change, including sample flips |
| `get_automation` | read | A pattern's automation lanes that hold values |
| `set_automation` | edit | Sets, removes or replaces points of one lane |
| `set_pattern_settings` | edit | First and last step, sync rate, direction |
| `clear_pattern` | edit | Empties a pattern's steps and automation |
| `copy_pattern` | edit | Copies a pattern over another of the same kind of track |
| `duplicate_pattern` | edit | Copies into a chosen or the next empty pattern |

### Scenes and chains

| Tool | Writes | Does |
|---|---|---|
| `get_scenes` | read | Scene chain, current chains and the 16 scenes |
| `set_chain` | edit | Sets the scene chain or a track's pattern chain |
| `set_scene` | edit | Sets tracks' chains in a scene and marks it saved |

### Project settings and checks

| Tool | Writes | Does |
|---|---|---|
| `get_settings` | read | Name, tempo, swing, scale and sound settings |
| `set_settings` | edit | Changes any of them (`partial` fields) |
| `undo` | edit | Undoes the last edit |
| `redo` | edit | Redoes it |
| `diff_vs_original` | read | Byte ranges changed since opening, with field status |
| `validate` | read | Checks the project as it would be saved, and what exports leave out |
| `get_fields` | read | The field registry with offsets, status, evidence and small raw values |

### Synth patches

| Tool | Writes | Does |
|---|---|---|
| `list_pack_patches` | read | The pack's patch banks |
| `get_patch` | read | Synth 1 or 2's patch by parameter id |
| `set_patch_params` | edit | Changes parameters and the patch name (`partial`) |
| `load_pack_patch` | edit | Copies a pack patch into Synth 1 or 2 |
| `export_patch_syx` | disk | Writes a `.syx` file to the exports folder; never overwrites |

### CIRCUIT-HACKS sequencer

All are `partial` and not checked on a device ([details](circuit-hacks.md)). The writers also work with the `official` firmware chosen, which ignores the data on a device.

| Tool | Writes | Does |
|---|---|---|
| `get_sequencer_mods` | read | Step mods, play order, arpeggiator and chain rule, read in the release layout |
| `set_step_mods` | edit | Step frequency, random-mutate, dynamics (last two refused under `circuit-hacks-beta`) |
| `set_play_order` | edit | Fractal, deconstructed or off |
| `set_arpeggiator` | edit | A Synth or MIDI pattern's arpeggiator |
| `get_chain_settings` | read | Chain mode, scene flags and repeats, and why they cannot be written |
| `set_chain_rule` | edit | A pattern's chain rule (refused under beta) |
| `set_chain_mode` | edit | Project chain mode (refused under beta) |
| `set_scene_chain_settings` | edit | A scene's chain mode and repeats (refused under beta) |

### CIRCUIT-HACKS own synth

| Tool | Writes | Does |
|---|---|---|
| `list_own_synth_patches` | read | Example patches (no FM ones under `circuit-hacks`) |
| `set_own_synth` | edit | Writes an example patch to MIDI 1 or 2, or removes the saved one |
| `own_synth_backup` | disk | Backs up every own-synth patch under a folder to a new file |
| `own_synth_backup_list` | read | Patches in a backup file |
| `load_own_synth_backup` | edit | Writes a backed-up patch to MIDI 1 or 2 |
| `own_synth_restore_plan` | read | Plans a restore into a local pack copy; returns a token |
| `own_synth_restore` | disk | Restores into a local pack copy, never a card. **Needs `confirm` and `token`** |

See [own-synth backup](own-synth-backup.md).

### Files, exports and templates

| Tool | Writes | Does |
|---|---|---|
| `save_copy` | disk | New file in the copies folder; never overwrites |
| `export_midi` | disk | Multitrack `.mid` to the exports folder; **overwrites an earlier export** |
| `export_als` | disk | Live set (and play-along set) to the exports folder; **overwrites an earlier export**. Needs Live 12 Suite |
| `list_templates` | read | Blank and your templates |
| `new_project` | disk | New project from a template, as a new file, and opens it |
| `save_template` | disk | Saves as a template; never overwrites |

### Live

Needs Live with Producer Pal; the link has not been tried against a real Live set. `CIRCUIT_DESK_LIVE_URL` overrides `http://localhost:3350/mcp`.

| Tool | Writes | Does |
|---|---|---|
| `live_status` | read | Link state and last push |
| `live_link` | Live | On: pushes all clips, then changed ones. Off: stops |
| `push_to_live` | Live | One push, replacing notes in the project's rows |

### SD card and packs

| Tool | Writes | Does |
|---|---|---|
| `card_list` | read | Mounted cards, packs, local pack copies; with `pack`, its slots and samples |
| `card_write_plan` | read | Plans writing a saved `.ncs` into a slot; returns a token |
| `card_write` | card | Writes it. **Needs `confirm` and `token`** |
| `sample_import_plan` | read | Plans a sample import; returns a token |
| `sample_import` | card | Imports into a card or local pack. **Needs `confirm` and `token`** |
| `card_backups` | read | Backup sets |
| `card_restore_plan` | read | Plans a restore; returns a token |
| `card_restore` | card | Restores a backup set. **Needs `confirm` and `token`** |
| `copy_pack_local` | disk | Copies a pack folder into the local packs folder; never overwrites |
