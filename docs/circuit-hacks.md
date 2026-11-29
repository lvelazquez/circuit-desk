# CIRCUIT-HACKS support

[CIRCUIT-HACKS](https://github.com/Ghillermo/CIRCUIT-HACKS-RC) is a community firmware for the Circuit Tracks (MIT, © 2026 Ghillermo). Circuit Desk's support is written from that project's source code and notes.

**None of it has been checked against a device by this project**: not the file layouts it reads and writes, and not how the preview sounds or plays. Every such field is `partial`. Edits go to copies.

## Choosing the firmware

Playback ▾ › **Your Circuit's firmware** (or the MCP `firmware` tool). The choice changes what is previewed, editable and validated. It never changes bytes by itself: all CIRCUIT-HACKS data is kept whichever you choose.

| Choice | For | MIDI 1 / 2 |
|---|---|---|
| Official 1.2.1 (default) | Novation's firmware | Drive external gear |
| HACKS release | Release-candidate builds (RC4 layouts) | CIRCUIT-HACKS' own synth |
| HACKS beta | Beta 5.x **and Alpha 7** | CIRCUIT-HACKS' own synth |

There is no separate Alpha choice. The app does not detect your build; `npm run app:device-dump -- fwid` can ask a connected device ([command line](command-line.md)).

## Release compared with beta and Alpha

These are the only differences between the two choices:

| | HACKS release | HACKS beta (and Alpha 7) |
|---|---|---|
| Random-mutate and dynamics when playing (preview and MIDI out) | Read as the release candidates read them | Read as Beta 5.3+ and Alpha 7 read them |
| Drum step frequency count | Restarts when a track with several patterns changes pattern | Does not restart |
| Example patches offered | 33 (oscillator and VA-drum) | 81 (also 48 FM) |
| Edit step frequency, play order, arpeggiator | Yes | Yes |
| Edit random-mutate and dynamics | Yes | No: stored differently |
| Edit chain rules, chain mode, scene chain mode and repeats | Yes | No: stored differently |

Everything else is treated the same, including data that only some builds use: for example, a project's saved own synth plays with the engine it names, and stored pattern-group chains play, under either choice.

Under the beta choice, the Inspector and `get_sequencer_mods` still *display* random-mutate and dynamics in the release layout, so what they show can differ from what the preview plays.

Chain settings also cannot be edited, under either choice, when the project holds data that marks it as a beta or Alpha project (extra lanes, scene chains of pattern groups, or Alpha 7 settings).

## Previewed

With either HACKS choice:

- **Own synth on MIDI 1 / 2:** oscillator, VA-drum, FM, sample, granular and wavetable engines. Line input and the FX sequencer engine make no sound of their own. Not modelled: the voice limiter, FM voices shared between the two tracks, and the Setup view's global velocity controls.
- **Sequencer:** step frequency, random-mutate and dynamics (rolled at playback), play orders, arpeggiator, chain rules, pattern-group chains, scene repeats, pattern mutate lists.
- **Own-synth lanes:** extra automation lanes and the step-drummer.
- **Drum features:** the extra drum knobs (filter modes, envelopes, ring modulator, bitcrush, distortion type and others) and side-chains triggered by note tracks, with Preview FX on.
- **Master FX and the FX sequencer.**

Not played: Alpha 7's Macros 2 lanes, the jump sequencer (its track is silent and the export says so), the live-input arpeggio, and custom scales (mutation uses the project's scale type).

Files do not carry everything. MIDI and Live exports include play orders, arpeggios and chains, but not step frequency, random-mutate or dynamics, and the own synth's extra lanes, step-drummer and FX sequencer have no CC.

## Master FX

In the Mixer view: Gater, Auto-Filter low pass and high pass, Digitise, Phaser and Glitch, the bottom-row slots (pads 26–30), the mechanical gesture and the compressor. Hold a pad or latch it.

The knobs and slots start from what the project stores. **Changes in this panel are preview-only and are never saved.** The behaviour follows the RC4.x builds, under either HACKS choice. The compressor's threshold, ratio and timing are this app's estimates. Exporting preview audio includes latched effects.

## Editable

All are undoable project edits.

| Data | Where in the app | MCP |
|---|---|---|
| Step frequency, random-mutate, dynamics | Inspector | `set_step_mods` |
| Pattern play order | Inspector | `set_play_order` |
| Arpeggiator | Inspector | `set_arpeggiator` |
| Chain rules and chain mode | Inspector | `set_chain_rule`, `set_chain_mode` |
| Scene chain mode and repeats | Scenes | `set_scene_chain_settings` |
| A MIDI track's own synth: write an example patch or remove it | Sounds › MIDI 1 / 2 | `set_own_synth` |
| A MIDI track's own synth from a backup | No button | `load_own_synth_backup` |
| Own-synth slots in a **local pack copy** | No button | `own_synth_restore` |

Notes:

- Step mods need a note or hit on the step, as on the device.
- The first drum step mod in a project marks the project for it and clears bytes 8–39 of all 32 drum patterns, as the firmware does.
- Choosing a play order sets the direction to forward. Choosing a direction with a HACKS choice turns the play order off.
- The app hides these controls with the official firmware chosen. The MCP tools do not.

The own synth's parameters are shown read-only. They cannot be edited one by one.

Own-synth backup and restore is also available from the command line: see [own-synth backup](own-synth-backup.md).

## Preserved only

Kept byte for byte and not editable:

- Pattern-group chains, pattern mutate lists, jump sequencer and step-drummer settings.
- Extra automation lanes of the own synth and Alpha 7's Macros 2 lanes (pattern copy and clear move them with their pattern).
- Extra drum knobs and note-track side-chain sources (shown read-only in Sounds › Drums). Loading a pack patch keeps the bytes the firmware stores inside the synth patches.
- Master FX knobs and slots.
- Any other data in the project's tail.

When an edit changes patterns or scenes, the checksum of an appended CIRCUIT-HACKS section that matched before is refreshed, so the firmware does not drop it. `validate` reports sections whose checksum does not match.

## Never checked on a device

- Every read and write layout above.
- Every sound: own synth, drum features, Master FX and compressor.
- Every playback rule for the sequencer features.
- Loading a project, own synth or patch bank that Circuit Desk wrote.

Some of the audio code has been compared with the firmware's own code running in emulation. Those reference renders are firmware-derived and are not in the repository, and an emulation is not a device.
