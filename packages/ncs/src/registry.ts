// The field registry: every byte of the stock file belongs to exactly one entry, with how far
// we trust our reading of it. Editors may only change `verified` fields.
import { OWN_FIELDS } from "@circuit-desk/patch";
import * as L from "./layout.ts";

/**
 * - `verified`: the meaning is confirmed on a device (so far: by the upstream project's editor).
 * - `partial`: the meaning is likely, from evidence short of a device check.
 * - `unknown`: kept byte for byte and shown raw.
 */
export type FieldStatus = "verified" | "partial" | "unknown";

export interface Field {
  id: string;
  offset: number;
  size: number;
  status: FieldStatus;
  /** Where the reading comes from. */
  evidence: string;
}

const UPSTREAM = "upstream sd_app.html editor, used on a device";

/** Top-level regions of the file, in order. They cover all 160 780 bytes. */
export const SESSION_FIELDS: readonly Field[] = [
  { id: "header.magic", offset: 0x00, size: 4, status: "verified", evidence: "sd_app.html:732" },
  { id: "header.size", offset: L.HEADER_SIZE_AT, size: 4, status: "verified", evidence: "xlanes.py: the Projects view compares it with the file size" },
  { id: "header.word08", offset: 0x08, size: 4, status: "unknown", evidence: "NOTAS session map: 'versions'" },
  { id: "header.colour", offset: L.COLOUR_AT, size: 4, status: "partial", evidence: "values 0–13 in 152 projects; the Novation validator has 'Session colour out of range'" },
  { id: "header.name", offset: L.NAME_AT, size: L.NAME_LEN, status: "verified", evidence: "sd_app.html:998" },
  { id: "header.word30", offset: 0x30, size: 4, status: "unknown", evidence: "not described" },
  { id: "tempo", offset: L.TEMPO_AT, size: 1, status: "partial", evidence: "values 40–174 in 152 projects: reads as BPM (docs/card-survey.md)" },
  { id: "swing", offset: L.SWING_AT, size: 1, status: "partial", evidence: "50 in 84 of 152 projects, otherwise 22–70: reads as percent" },
  { id: "swingSync", offset: L.SWING_SYNC_AT, size: 1, status: "unknown", evidence: "3 in all 152 projects; the validator has 'Swing sync rate out of range'" },
  { id: "header.reserved", offset: 0x37, size: 9, status: "unknown", evidence: "zero in all 152 projects" },
  { id: "scenes", offset: L.SCENE0, size: L.NSCENES * L.SCENE_SIZE, status: "verified", evidence: "NOTAS, scenes located 2026-10-13" },
  { id: "chains", offset: L.CHAIN0, size: L.NCHAINS * 4, status: "verified", evidence: "NOTAS, scenes located 2026-10-13" },
  { id: "patterns.synth", offset: L.SYNTH0, size: 16 * L.PAT, status: "verified", evidence: UPSTREAM },
  { id: "synthPatchIndex", offset: L.SYNTH_GAP, size: L.SYNTH_GAP_N, status: "partial", evidence: "sd_app.html:1029: bytes +0 and +8 are the patch index of Synth 1 and 2; the rest is not described" },
  { id: "patterns.drum", offset: L.DRUM0, size: 32 * L.DPAT, status: "verified", evidence: UPSTREAM },
  { id: "drumGap", offset: L.DRUM_GAP, size: L.DRUM_GAP_N, status: "unknown", evidence: "NOTAS session map: '8 B between blocks (with data)'" },
  { id: "patterns.midi", offset: L.MIDI0, size: 16 * L.PAT, status: "verified", evidence: UPSTREAM },
  { id: "looseSettings", offset: L.LOOSE, size: 16, status: "unknown", evidence: "+2/+3 and +10/+11 vary as matching pairs across 152 projects" },
  { id: "scaleRoot", offset: L.LOOSE + 16, size: 1, status: "verified", evidence: "Device 2026-11-24: root C → G on the Circuit changed only this byte (0 → 7) in the saved project, no note bytes, while its MIDI out moved every synth note +7. Stored notes are relative to the root (card: 98.5 % fit from C vs 87.7 % from the root; NOTAS:1828)" },
  { id: "scaleType", offset: L.LOOSE + 17, size: 1, status: "partial", evidence: "0–15 in guide order: 0 (Natural Minor, default) in 86 projects, 15 (Chromatic) in 18; notes fit it 98.5 % (settings.ts)" },
  { id: "looseSettings.tail", offset: L.LOOSE + 18, size: L.LOOSE_N - 18, status: "unknown", evidence: "+18 (0–15), +19 (0–7), +20/+21 (59–65, mostly 64) vary; meaning unknown" },
  { id: "patch.synth1", offset: L.PATCH0, size: L.PATCH_SIZE, status: "partial", evidence: "Novation Programmer's Reference v3 Synth Patch Format, field table in packages/patch; 1 050 card patches in range (tools/patch-sweep.ts). Verified after one device dump matches (plan D-8)" },
  { id: "patch.synth2", offset: L.PATCH0 + L.PATCH_SIZE, size: L.PATCH_SIZE, status: "partial", evidence: "Novation Programmer's Reference v3 Synth Patch Format, field table in packages/patch; 1 050 card patches in range (tools/patch-sweep.ts). Verified after one device dump matches (plan D-8)" },
  { id: "drumBlock", offset: L.DRUM_BLOCK, size: 4 * L.DRUM_RECORD, status: "partial", evidence: "firmware drum descriptors (0x08058FA0): bytes 0–6 of each 11-byte record are sample, level, pitch, decay, distortion, EQ, pan; 7–10 reserved. Read by sound.ts" },
  { id: "projectParams", offset: L.PROJECT_PARAMS, size: L.PROJECT_PARAMS_N, status: "partial", evidence: "firmware project descriptors (0x08057AD0) and the Programmer's Reference: reverb, delay, sends, FX bypass, sidechains, levels, pans; offsets 11–15 and 30 reserved. Read by sound.ts" },
  { id: "tail", offset: L.TAIL, size: L.TAIL_N, status: "unknown", evidence: "not read by stock; not zero in 24 of 152 projects; CIRCUIT-HACKS keeps signed blocks here" },
];

/**
 * CIRCUIT-HACKS' sections after the stock part, at fixed offsets of the file (a file may hold any of
 * them; bytes before a later one can be filler). `partial`: read from the firmware's builder, not
 * checked against a device by us. Kept byte for byte, except that an edit refreshes the sum of a
 * section that matched, and a pattern copy or clear moves its lanes (modlanes.ts).
 */
export const TRAILER_FIELDS: readonly Field[] = [
  { id: "trailer.xln1", offset: L.SESS_SIZE, size: L.XLN1_HEADER + L.XLN1_DATA, status: "partial", evidence: "tools/xlanes.py: extra lanes of MIDI 1/2's own synth, 16 blocks (track × 8 + pattern); header with a bitmap and the sum of MIDI 1/2's 16 patterns" },
  { id: "trailer.scn3", offset: L.SCN3_AT, size: L.SCN3_HEADER + L.SCN3_DATA, status: "partial", evidence: "tools/scrules.py: pattern-group chains now and per scene; header with the sum of the 16 scenes" },
  { id: "trailer.m2l1", offset: L.M2L_AT, size: L.M2L_HEADER + L.M2L_DATA, status: "partial", evidence: "tools/m2lanes.py (Alpha 7.42, released in 7.48, untested Alpha): Macros 2 lanes of Synth 1/2, 16 blocks (synth × 8 + pattern) of 8 knobs × 32 steps × 2 values, 0xFF = none; header with version 1, bitmap, length and the sum of Synth 1/2's 16 patterns. Part of the .ncs file, not a separate file" },
];

/** Regions inside one note-track pattern (3 240 bytes). */
export const NOTE_PATTERN_FIELDS: readonly Field[] = [
  { id: "steps", offset: 0, size: L.NSTEPS * L.STEP, status: "verified", evidence: UPSTREAM },
  { id: "lastStep", offset: L.SETT, size: 1, status: "verified", evidence: "NOTAS audit 2026-10-13: byte 0 = last step" },
  { id: "firstStep", offset: L.SETT + 1, size: 1, status: "verified", evidence: "NOTAS audit 2026-10-13: byte 1 = first step" },
  { id: "syncRate", offset: L.SETT + 2, size: 1, status: "verified", evidence: "stock reads it at 0x0803C744" },
  { id: "direction", offset: L.SETT + 3, size: 1, status: "verified", evidence: "stock reads it at 0x0803C790" },
  { id: "settings4to6", offset: L.SETT + 4, size: 3, status: "unknown", evidence: "not read by stock. CIRCUIT-HACKS RC builds: per-pattern chain rule (tools/patchain.py c_pcrule). Alpha 7, untested on a device by us, project data kept by pattern number: Synth 1/2 patterns 1–5 bytes 4–5 = the Macros 2 knob block (0xD9, sum, 8 parameter rows; tools/novasec.py use_fix) and patterns 1–8 byte 6 = knob 1–8's second destination (Alpha 7.52, use_v12); MIDI 2 pattern 8 bytes 4–5 = the global macro view's signature 0xD8 and sum (tools/gmview.py use_rows); MIDI 1 pattern 8 bytes 4–6 and MIDI 2 pattern 8 byte 6 = its page-2 grid, unsigned (tools/gmgrid.py)" },
  { id: "settings7", offset: L.SETT + 7, size: 1, status: "unknown", evidence: "not read by stock; CIRCUIT-HACKS play order" },
  { id: "settings8to39", offset: L.SETT + 8, size: L.SETN - 8, status: "unknown", evidence: "not read by stock; not zero in 24 of 152 projects. CIRCUIT-HACKS own-synth blocks, read only when tag + index (+ sum) match: 0xC6 on MIDI 1/2 patterns 0–4, 0xCA/0xCB on MIDI 2 patterns 5–6, 0xC8 on Synth 1/2 (ownsynth.ts; record fields in OWN_SYNTH_FIELDS). Alpha 7, untested on a device by us: MIDI 1 pattern 8 = the Master FX step sequencer (tools/fxstep.py), MIDI 2 pattern 8 = the global macro view's links (tools/gmview.py)" },
  { id: "automation", offset: L.LANE0, size: L.NLANES * L.LANE, status: "partial", evidence: "the storage is known; which parameter each lane drives is not" },
];

/** Regions inside one drum pattern (1 704 bytes). */
export const DRUM_PATTERN_FIELDS: readonly Field[] = [
  { id: "velocity", offset: 0, size: 32, status: "verified", evidence: UPSTREAM },
  { id: "probability", offset: 32, size: 32, status: "verified", evidence: UPSTREAM },
  { id: "sampleFlip", offset: 64, size: 32, status: "verified", evidence: UPSTREAM },
  { id: "microSteps", offset: 96, size: 32, status: "verified", evidence: UPSTREAM },
  { id: "lastStep", offset: L.DSETT, size: 1, status: "verified", evidence: "as note patterns" },
  { id: "firstStep", offset: L.DSETT + 1, size: 1, status: "verified", evidence: "as note patterns" },
  { id: "syncRate", offset: L.DSETT + 2, size: 1, status: "verified", evidence: "as note patterns" },
  { id: "direction", offset: L.DSETT + 3, size: 1, status: "verified", evidence: "as note patterns" },
  { id: "settings4to39", offset: L.DSETT + 4, size: L.SETN - 4, status: "unknown", evidence: "not read by stock; not zero in 24 of 152 projects. CIRCUIT-HACKS: bytes 8–39 = a byte per step (dynamics, frequency, mutate) in a project marked \"DQ\" (tools/drumpat.py); Desk's pattern copy and clear leave them with the destination" },
  { id: "automation", offset: L.DLANE0, size: L.DLANES * L.LANE, status: "partial", evidence: "NOTAS:1178: lanes 0–3 the drum knobs, 4 level, 5/6 FX sends, 7 pan; no device check of ours yet" },
];

/**
 * The CIRCUIT-HACKS own-synth record (172 bytes: a bank record's padding, or rebuilt from a
 * project's blocks). `partial` at best: read and shown, never edited field by field (packages/patch
 * ownsynth.ts). A whole record can be written into a project (OWN_SYNTH_BLOCK_FIELD).
 */
export const OWN_SYNTH_FIELDS: readonly Field[] = OWN_FIELDS;

/**
 * CIRCUIT-HACKS sequencer data the app can write (hacksedit.ts). It lies inside fields the stock
 * tiling calls `unknown` or does not split (a note step's bytes 2 and 3), so it is listed apart.
 * `partial`: the layout the published RC builds' code reads and writes, not checked on a device.
 */
export const HACKS_EDIT_FIELDS: Readonly<Record<"stepMods" | "drumStepMods" | "drumStepMark" | "playOrder" | "arpeggiator" | "arpModifiers" | "chainRule" | "chainBlock", Pick<Field, "id" | "status" | "evidence">>> = {
  stepMods: { id: "CIRCUIT-HACKS step mods", status: "partial", evidence: "note step bytes 2 and 3: tools/stepmod.py c_rfset, mutate39.py c_mutpad (RC4 layout); not checked on a device" },
  drumStepMods: { id: "CIRCUIT-HACKS drum step mods", status: "partial", evidence: "drum pattern + 0x88 + step: tools/drumpat.py c_dqpad (RC4 layout); not checked on a device" },
  drumStepMark: { id: "CIRCUIT-HACKS drum step mark", status: "partial", evidence: "\"DQ\" at tail + 998: tools/drumpat.py c_dqmark; not checked on a device" },
  playOrder: { id: "CIRCUIT-HACKS play order", status: "partial", evidence: "pattern settings byte 7: tools/playmode.py c_pmpspad, in every release candidate; not checked on a device" },
  arpeggiator: { id: "CIRCUIT-HACKS arpeggiator", status: "partial", evidence: "\"ARP1\" block at tail + 280: tools/arp.py c_arset, c_arsum; not checked on a device" },
  arpModifiers: { id: "CIRCUIT-HACKS arpeggiator modifiers", status: "partial", evidence: "\"ARM1\" block at tail + 320: tools/arp.py c_armset (use_mods); not checked on a device" },
  chainRule: { id: "CIRCUIT-HACKS chain rule", status: "partial", evidence: "pattern settings bytes 4..6 (release candidates): tools/patchain.py c_pcpad, c_pcget; not checked on a device" },
  chainBlock: { id: "CIRCUIT-HACKS chain mode and scene repeats", status: "partial", evidence: "\"CTC1\" at the start of the tail: tools/patchain.py c_pcfix, c_pcsumv; not checked on a device" },
};

/** Returns the first gap or overlap in `fields` over `[0, total)`, or null when they tile it exactly. */
export function tilingProblem(fields: readonly Field[], total: number): string | null {
  let at = 0;
  for (const f of fields) {
    if (f.offset !== at) return `${f.id} starts at ${f.offset}, expected ${at}`;
    if (f.size <= 0) return `${f.id} has size ${f.size}`;
    at += f.size;
  }
  return at === total ? null : `fields end at ${at}, expected ${total}`;
}

export function fieldById(fields: readonly Field[], id: string): Field {
  const f = fields.find((x) => x.id === id);
  if (!f) throw new Error(`no field ${id}`);
  return f;
}

/**
 * Bytes 8..39 of the pattern settings when they hold an own synth (part of `settings8to39`, which is
 * `unknown` otherwise): writing or removing a whole record is allowed, on copies only.
 */
export const OWN_SYNTH_BLOCK_FIELD: Pick<Field, "status" | "evidence"> = {
  status: "partial",
  evidence: "CIRCUIT-HACKS builder: tools/projsyn.py c_ysput, tools/wtui.py c_wtsave, tools/fm8store.py c_fsprj; those routines emulated against our bytes, no device load",
};
