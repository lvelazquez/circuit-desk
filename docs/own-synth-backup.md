# Own-synth backup and restore

CIRCUIT-HACKS' own synth on MIDI 1 / 2 keeps its patches where Components does not look: 128 slots in the padding of a pack's synth patch banks, and the current patch of each MIDI track inside the project. Circuit Desk backs both up to one file and restores them into copies. Status: the layout is `partial` (read from the firmware builder's tools, `packages/patch/src/ownsynth.ts`); tested on synthetic data only, and no restored bank has been loaded on a device.

## Where the patches live

| What | Where |
|---|---|
| Slot `n` (0–127) | `Patches/BB_PATCHBANK.cpb`, bank `BB = n / 8`, record `r = n % 8`: the 172 bytes at `512·r + 340` |
| Its 8-operator FM record | the same file, 224 bytes at `4096 + 512·r` |
| A track's own synth | the project (`.ncs`), in pattern settings (`packages/ncs/src/ownsynth.ts`) |

A slot holds a patch when its 172 bytes start with `CTM1`. Upstream: `tools/patchtool.py` (header), `tools/mpatch.py`, `tools/fm8store.py`.

## Commands

```sh
npm run own-synth -- backup "$HOME/Circuit Desk/Card copy/2026-11-19"    # a card copy, a pack, or a folder of .ncs
npm run own-synth -- list "<file>.ownsynth.json"
npm run own-synth -- restore "<file>.ownsynth.json" "$HOME/Circuit Desk/Packs/03_Name"          # dry run
npm run own-synth -- restore "<file>.ownsynth.json" "$HOME/Circuit Desk/Packs/03_Name" --yes
```

The MCP tools are `own_synth_backup`, `own_synth_backup_list`, `own_synth_restore_plan`, `own_synth_restore` and `load_own_synth_backup`. There is no button for them in the app yet.

- **Backup** reads only. It writes a new file in `~/Circuit Desk/Exports/Own synth/` and never overwrites one. Nothing is written when no patch is found.
- **Restore into a pack** writes a local pack copy only (`~/Circuit Desk/Packs/NN_Name`, made with `copy_pack_local`), never a card or a device.
  - It is a plan first, then the write with the plan's token; each bank file is backed up, written through a temporary file and read back (the same steps as a card write; `card_restore` undoes it).
  - A patch goes back to its own slot. `--from` picks the pack when the backup holds several, `--slots` some of them. `--entry n --to-slot s` puts one patch, a project's included, in any slot.
  - A slot that holds something else is skipped unless `--replace`.
  - A slot whose synth patch the pack does not have (no bank file, or a short bank) is skipped: a synth patch is never made up.
  - The 340-byte synth patches are not changed. A bank shorter than needed grows with `0xFF`, as upstream's `patchtool.py` does it.
- **Restore into a project** (`load_own_synth_backup`) is an undoable edit of an open project, saved to a copy like any other.

## The file

UTF-8 JSON, `*.ownsynth.json`.

```json
{
 "format": "circuit-desk own-synth backup",
 "version": 1,
 "created": "2026-11-25T12:00:00.000Z",
 "from": "2026-11-19",
 "patches": [
  { "source": { "kind": "pack", "pack": "03_Name", "slot": 9 },
    "name": "Bass", "engine": "osc", "state": "ok",
    "ctm": "<base64, 172 bytes>", "fm8": null },
  { "source": { "kind": "project", "pack": "03_Name", "file": "00_Song.ncs", "track": 2 },
    "name": "", "engine": "fm", "state": "ok",
    "ctm": "<base64, 172 bytes>", "fm8": "<base64, 224 bytes>" }
 ]
}
```

- `ctm` is the whole padding, the bytes of an upstream `.ctm` file.
- `fm8` is the slot's FM record when one is there (it starts `FM8` 1), whether or not the patch uses it.
- `name`, `engine` and `state` are for people; reading a file takes them from `ctm`. `state` `bad-sum` marks a damaged record, kept byte for byte.
- `source.pack` is `null` for projects in a folder that is not a pack. A project carries only some of the 172 bytes; the rest read as `0xFF`.
- A backup is your data. Never commit one.

## From a connected device

The messages Circuit Desk allows read projects (kind 3) and nothing else ([device-transfer.md](device-transfer.md)), so over USB only the own synths saved in projects can be backed up: download the projects, then back up the folder.

```sh
npm run app:device-transfer -- get 1 2 3 --yes
npm run own-synth -- backup "$HOME/Circuit Desk/Device/<timestamp>"
```

The 128 pack slots are in the patch banks (kind 4), which are not on the allowlist. Until that changes, copy the SD card and back up the copy.
