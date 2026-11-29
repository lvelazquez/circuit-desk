# User guide

How to work in the Circuit Desk app. For what is and is not written to disk, card and device, see the [README](../README.md#what-is-and-is-not-written). CIRCUIT-HACKS controls are in [their own page](circuit-hacks.md).

**Contents:** [window](#the-window) · [library and files](#library-and-files) · [templates](#templates) · [Circuit view](#circuit-view) · [Editor](#editor) · [Inspector](#inspector) · [project](#project-settings) · [Mixer](#mixer) · [Sounds](#sounds-and-patches) · [Pack and samples](#pack-and-samples) · [Scenes](#scenes-and-chains) · [playing](#playing) · [recording](#recording) · [export](#export) · [MIDI out](#midi-out) · [Live link](#live-link) · [card write and restore](#card-write-and-restore) · [keyboard](#keyboard) · [sound reports](#sound-reports)

## The window

- **Toolbar:** project name, Play, Follow, what to play, Playback ▾, Keys, Save, Undo, Redo, Live and Export ▾.
- **Library** on the left; it closes when a project opens, and the Projects button brings it back.
- **Circuit panel** in the middle, with the **Inspector** under it.
- **Views** beside the panel: Editor, Scenes, Sounds, Mixer, Pack and Project (⌘2–⌘7; ⌘1 moves focus to the panel's pads).
- A **status line** at the bottom says what just happened, with a Reveal button for files.

Numbers match the device: steps 1–32, patterns 1–8, scenes 1–16.

## Library and files

- The library lists the `.ncs` files under `~/Circuit Desk/Card copy/`, grouped by pack with their slot numbers, followed by your copies. Put a copy of your SD card there. Until that folder exists, the library shows an error.
- Search filters by project, pack or file name. Pack folders collapse and expand.
- Open any other `.ncs` file with File › Open Project (⌘O). Files that are not Circuit Tracks projects are not listed.
- Rename the open project by double-clicking its name in the toolbar or library (or F2 in the library). The name is up to 32 plain ASCII characters.
- **Save (⌘S)** never changes a file outside `~/Circuit Desk/Copies`. The first save makes a copy there, named after the project, and later saves overwrite that copy.
- **Save a Copy (⌥⌘S)** writes a separate, time-stamped snapshot.
- Edits stay in memory until you save. The app does not ask before quitting.
- **Undo (⌘Z) and redo (⇧⌘Z)** cover project edits, up to 200 per project. Edits from the app and from the [MCP server](mcp.md) share one history. A group edit, such as dragging several notes, is one undo.

A project's samples and patch banks come from its pack folder (`NN_Pack/Sessions/` beside `PCM/` and `Patches/`). A copy remembers the pack it came from. A project outside a pack has no samples; drums then play rough stand-in sounds.

## Templates

- **New Project from Template (⌘N)** makes a new file in `Copies` and opens it. The built-in **Blank** template is an empty project at 120 BPM with the Programmer's Reference default patch on both synths. It has not been compared with a new project saved by a device.
- **Save as Template (⇧⌘S)** saves the open project, with its edits, to `~/Circuit Desk/Templates`. Existing templates are never overwritten.

## Circuit view

A panel laid out like the device. **Shift** (the button, or holding the Shift key while clicking) gives a button its second function.

| Control | Does |
|---|---|
| Macro knobs | Set the resting position of Synth 1 or 2's patch macros (an undoable patch edit). Master Volume and Master Filter are disabled: projects do not save them |
| Track buttons | Choose one of the 8 tracks |
| **Note** | Note tracks: 16 step pads (1–16 or 17–32) and a 16-pad keyboard laid out by the project's scale. Drum tracks: all 32 steps |
| **Velocity**, **Gate** | Pick a step on the top rows, set its level on the bottom rows (drums have no Gate) |
| **Pattern Settings** | A pad sets the last step; Shift + pad sets the first |
| Shift + Pattern Settings | **Probability**: 8 levels, from 12.5 % to always |
| **Patterns** | One column per track. A pad edits that pattern; Shift + pad chains up to it; ▲ ▼ show patterns 1–4 or 5–8 |
| Clear, Duplicate | Clear a step; or, in Patterns view, clear or copy a pattern |
| Scales, Tempo/Swing, Preset, Mixer, FX | Open the matching view |
| Shift + Patterns | Lock or unlock the view (stop or resume following playback) |

On pattern pads: Delete clears, ⌘C copies, ⌘V pastes over, ⌘D duplicates into the next empty pattern. Patterns copy only between tracks of the same kind (Synth, MIDI or drums), with their settings and automation.

The panel's Record button is disabled. Record from [Playback ▾](#recording), F9 or ⌥⌘R.

## Editor

Choose a track and pattern, a tool (**Select** or **Draw**, B switches) and a snap (a step or a sixth of a step). The piano roll shows Synth and MIDI tracks; the drum lanes and automation are below it.

### Mouse

| Action | Piano roll | Drum lanes |
|---|---|---|
| Select | Click, or drag a box; Shift or ⌘ adds | Same |
| Move | Drag (time and pitch) | Drag (time and drum) |
| Copy | Alt-drag | Alt-drag |
| Length | Drag a note's end; drag the start of a long note to trim | |
| Add or remove | Double-click | Double-click a step to add |
| Paint | Draw tool; drag over existing notes to erase | Draw tool |
| Velocity | Drag the stems under the roll | |
| One sixth of a step | | Alt-click it |

⌘-drag snaps to a sixth. A step is drawn as six slots, one per micro-step.

### Keyboard

In the piano roll: arrows move the cursor, Enter or Space adds or removes a note, ⌥arrows move the selection, `[` `]` change length, `-` `=` velocity, `,` `.` nudge by a sixth, ⌘U quantizes, ⌘A / X / C / V / D select, cut, copy, paste and duplicate. In the drum lanes: keys 1–6 switch micro-steps, and the same selection keys apply.

### Automation

Each pattern has automation lanes: 6 points a step, values 0–127, and a value holds until the next point. Synth and MIDI tracks have 8 knob lanes plus level, reverb send, delay send and pan; drums have pitch, decay, distortion, EQ, level, sends and pan. What each lane drives is `partial`.

Click or drag to draw, Alt to erase. In a focused lane the arrows move and change values, Delete removes a point (Shift: the step) and Enter fills the step. **Add a lane** shows an empty one.

## Inspector

Under the panel, for the selected step, pattern and track:

- **Note step:** up to 6 notes, each with pitch, velocity, gate (1–96 sixths of a step) and start offset; the step's probability (0–7, 7 = always).
- **Drum step:** velocity, probability and which micro-steps sound.
- **Pattern:** first and last step, sync rate (1/32T to 1/4) and direction (forward, reverse, ping-pong, random).
- **Track chain:** which patterns play in turn.

A drum step's sample flip is kept and played; the app shows no control for it (the MCP `apply_edits` tool can set it).

## Project settings

Name, tempo (40–240), swing (20–80, 50 is straight), scale root and scale type. As on the device, notes are stored relative to the root, so changing the root transposes every note track. The scale type changes the keyboard pads; whether the device moves existing notes on a scale change is not confirmed.

## Mixer

- A strip per track: level, pan, reverb send, delay send, **Mute** and **Solo**.
- Reverb (type, decay, damping), delay (time, sync, feedback, width, slew, left:right ratio) and a bypass for both.
- Sidechains for Synth 1, Synth 2, MIDI 1 and MIDI 2: trigger drum, depth, attack, hold, decay.

Mute and solo affect playback only and are not saved. Everything else is a project edit, `partial` until checked on a device. With a CIRCUIT-HACKS firmware chosen, the [Master FX panel](circuit-hacks.md#master-fx) appears here.

## Sounds and patches

Pages: Synth 1, Synth 2, MIDI 1, MIDI 2 and Drums.

- **Synth 1 / 2:** the project's patch, page by page: Voice, Osc 1, Osc 2, Mixer, Filter, Env 1–3, LFO 1–2, FX, EQ, Mod Matrix and Macros, plus name and category. **Play C3** auditions it; **Export .syx** writes a single-patch file and sends nothing to a device. The layout is marked unverified until a device dump matches it. Out-of-range stored values are kept unless you change them.
- **Load a pack patch:** in the Pack view, choose a patch, then **Edit in Synth 1** or **2**. The pack's files are not changed.
- **MIDI 1 / 2:** choose what the track plays here: a built-in preset (keys, bass, lead, pad, pluck) or one of the pack's synth patches. This applies to Play, Keys and the preview WAV. It is an app setting: the project file and MIDI out are unchanged. CIRCUIT-HACKS differs: see [its page](circuit-hacks.md).
- **Drums:** each drum's sample, pitch, decay, distortion and EQ. Level and pan are in the Mixer.

### How close the preview is

The synth voice is an emulation built from the documented patch format and measurements of the firmware in emulation. Delay, reverb, chorus, distortion and EQ are approximations. Oscillators 14–29 play stand-ins unless you fetch the tables with `node tools/components-tables.ts` ([command line](command-line.md)). **Preview FX** in Playback ▾ turns the mix and effects off to compare.

## Pack and samples

- The pack's 64 sample slots, marked with the drums that use them; click to hear one.
- The pack's synth patch banks; click to hear a patch, turn on Keys to play it.
- **Import a sample:** choose a slot, a name (up to 23 characters) and a WAV or AIFF file. It is converted to 48 kHz, 16-bit, mono. **Review import** shows the conversion, the pack's sample memory afterwards and what will be written, backed up and removed. Tick the confirmation, then **Import**. An import that would exceed the pack's sample memory (about 196 s in total) is refused.

You can import into a pack on a card or a local pack copy. Other packs are read-only: **Make a local copy** copies the pack to `~/Circuit Desk/Packs` and opens the project from there.

Whether an imported file plays correctly on the device has not been checked.

## Scenes and chains

- The 16 scenes, which are saved, and the scene chain (from–to).
- For the selected scene, each track's pattern range; **Store current chains** saves what every track plays now.
- **Play scene** loops one scene.

The order of tracks inside a scene, and a scene lasting as long as its longest track chain, are assumptions not confirmed on a device.

## Playing

- **Space** (or ⌘↩ from anywhere) plays and stops. The menu beside Play chooses the current pattern chains, the scene chain, one scene, or one pattern on every track.
- **Follow (⌘L)** keeps the views on what is playing.
- Edits made while playing are heard from the same position.
- **Keys (M or ⌘K)** plays the current sound from the computer keyboard: A–; white keys, W E T Y U O P black keys, Z / X octave, C / V velocity, Esc off. Playing keys does not edit the project.

Playback applies swing, step probability and pattern direction. Probability and random direction are rolled on each pass.

## Recording

Recording works on Synth 1, Synth 2, MIDI 1 and MIDI 2, not on drums.

1. In Playback ▾, choose **Record from** (a MIDI input, or Keys only) and **Overdub** or **Replace**.
2. Press **F9** (or ⌥⌘R). Playback starts if it was stopped.
3. Press it again, or stop. The take is written as one undoable edit.

Notes are quantised to sixths of a step. Knob moves on the CCs that map to automation lanes are recorded too. A step holds 6 notes; the status line reports any that did not fit.

**Capture (⇧⌘C)** turns what you just played without recording (the last phrase, up to 2 bars) into the track's next empty pattern.

## Export

From File or Export ▾, into `~/Circuit Desk/Exports/<file name>/`:

| Export | Contents |
|---|---|
| MIDI file (⌘E) | One track per Circuit track, tempo, scene markers, automation as CC |
| Live set (⇧⌘E) | Ableton Live 12: Session rows per scene and per pattern, an arrangement, Live's starter instruments; also a play-along set that listens to the app over the IAC bus |
| Preview audio (⌥⌘E) | The current pattern chains as the built-in preview plays them, as WAV |
| Synth patch (⌥⌘P) | The current synth's patch as `.syx` |

MIDI and Live exports follow the saved scenes when there are any, otherwise the current chains. Files get swing, reverse and ping-pong, but every note is written regardless of probability, and random-direction patterns are written forward. The status line lists what was left out. Exporting again overwrites the previous MIDI, Live and WAV files. Live set export needs Ableton Live 12 Suite in `/Applications`.

## MIDI out

In Playback ▾:

- **Output:** the built-in preview, or a MIDI port (the Circuit over USB, the IAC bus into Live, and so on). For the Circuit, load the same project on the device.
- **Channels and notes:** *For the Circuit* (Synth 1–2 on channels 1–2, MIDI 1–2 on 3–4, drums on 10 at notes 60, 62, 64, 65), *Custom* (per track, also used by MIDI and Live exports) or *For the Live play-along set*.
- **Send MIDI clock:** adds clock with start and stop.

The app sends notes, CC and clock, never SysEx.

## Live link

Needs Ableton Live running with the [Producer Pal](https://producer-pal.org) device in the set.

- **Push to Live (⌥⌘L)** sends every Session clip once.
- **Live (⇧⌘L)** pushes everything, then sends changed clips shortly after each edit.

There is one Live track per Circuit track (found by name, created if missing), a row per scene and then per pattern. It replaces the notes of clips in those rows and deletes clips whose pattern became empty. Level, pan and send automation becomes clip envelopes where Producer Pal can write them; other automation is left out and reported.

The Live link has not been tried against a real Live set; its tests use a stand-in.

## Card write and restore

**File › Write to Card…** (or Export ▾):

1. **Save a copy** if the project has unsaved changes since its last copy. That file is what is written.
2. Choose the card, a pack (not pack 00) and a project slot (00–63, the file's number prefix).
3. **Review plan.** Nothing is written. It lists the file to write, what is backed up and removed, and warnings.
4. Tick the confirmation and **Write to card**.
5. Eject the card in Finder before removing it.

**Restore from a backup** in the same dialog lists earlier writes. Restoring is also planned and confirmed, and is itself backed up. The card must be mounted. A backup from a write that did not finish has to be restored by hand from its folder.

Card writing has not been checked on a real card and device.

## Keyboard

Press `?` (or Help › Keyboard Shortcuts, ⌘/) for the searchable list, which marks the keys that match Ableton Live. The list is defined in [`app/electron/shortcuts.ts`](../app/electron/shortcuts.ts), which also gives the menu its accelerators. F6 and Shift+F6 move between the window's regions.

## Sound reports

**Transport › Capture Last 10 Seconds (⇧⌘R)** saves the audio and note events from the built-in preview and Keys to `~/Circuit Desk/Exports/Reports/`, to help locate a glitch. The report includes the project's file path and synth patches, so check it before sharing.
