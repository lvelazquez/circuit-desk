// CIRCUIT-HACKS' own synth on MIDI 1 / 2: the patch record ("CTM1") and what it means.
// Read-only model with a lossless round trip: parseOwnPatch keeps every byte, buildOwnPatch writes the
// decoded fields back over that copy, so an unchanged patch builds to identical bytes.
//
// Sources (MIT, circuit-hacks-rc; read 2026-11-24, docs describe Beta 5.33):
//   the record:          tools/patchtool.py:24-32, tools/mpatch.py:14-19 (flags, codes, sum, version)
//   the LFO shape:       tools/mpatch.py:57-61 (byte 42 when byte 41 = 2), tools/vcf21.py:589-629 (shape order)
//   the blocks after 64: tools/modmx.py:31 + :616-625 (MX), tools/p4dest.py:13, :32-34, :62-65 (P4, NS),
//                        tools/fmeng.py:20 + :47 (FM), tools/vmode.py:14-15 (voice mode), tools/oscmod.py:9, :30, :40
//                        (one-oscillator and oscillator-mod depths), tools/wtui.py:16 (wavetable)
//   the 8-operator FM:   tools/fm8store.py:3-6, tools/fm8.py:7-20 (the 224-byte record after byte 4 096 of a bank)
//   parameter meaning:   docs/VOICES.md:93-106 (engines), :324-448 (knob pages), :454-479 (LFO, matrix), :666-730 (CC / NRPN)
//   code ranges:         tools/modmx.py:145-153 (the knobs' clamps) with tools/vcf21.py:132, :175-251, :449, :745 (bipolar
//                        codes) and :753 (granular Shift + K3 bipolar)
// Where the docs and the tool code disagree, the code (the firmware builder) wins and the note says so.

/** The padding after a 340-byte stock patch in a bank record; the own-synth record lives here. */
export const OWN_PAD_LEN = 172;
export const OWN_MAGIC = "CTM1";
/** Bytes 4..39 are summed into byte 40. */
const SUM_FROM = 4, SUM_TO = 40, SUM_AT = 40;
export const OWN_NAME_AT = 44;
export const OWN_NAME_LEN = 16;
/** Codes 1..34 live at byte 5 + code. */
export const OWN_CODES = 34;
const CODE0 = 6;

/** Where each block of the record lives (byte offset in the 172-byte padding). */
export const OWN_BLOCKS = {
  matrix: { at: 64, len: 24 },
  page4: { at: 88, len: 12 },
  fm: { at: 100, len: 21 },
  voice: { at: 126, len: 4 },
  nonSeq: { at: 130, len: 12 },
  oneOsc: { at: 142, len: 8 },
  wavetable: { at: 150, len: 13 },
  oscMod: { at: 163, len: 8 },
} as const;

/** The 8-operator FM record of slot n: bank byte 4 096 + 512 × (n mod 8), 224 bytes (fm8store.py:3-6). */
export const FM8_EXT0 = 4096;
export const FM8_REC_LEN = 224;
export const FM8_PARAMS = 216;
const FM8_SUM0 = 0x5a38;

// ── Engines and flags ────────────────────────────────────────────────────────────────────────

/** The engine as the device shows it on the engine row (VOICES.md:97-106; sd_app.html customColour). */
export type OwnEngine = "off" | "line" | "osc" | "va-drum" | "granular" | "sample" | "fx-seq" | "fm" | "wavetable";

export const OWN_ENGINE_NAMES: Readonly<Record<OwnEngine, string>> = {
  off: "Off", line: "Line input", osc: "Oscillator", "va-drum": "VA-drum", granular: "Granular", sample: "Sample",
  "fx-seq": "FX sequencer", fm: "FM", wavetable: "Wavetable",
};

/** The 7 voice modes, by stored code (poly.py:194-201; VOICES.md:221-235). */
export const OWN_VOICE_MODES: readonly string[] = ["Retrigger", "Legato", "Glide", "Poly", "Uni retrig", "Uni legato", "Uni glide", "Uni always-glide"];
/** LFO shapes by stored index (vcf21.py:589-590 + :629; triangle = 2 is the default). */
export const OWN_LFO_SHAPES: readonly string[] = ["Reverse saw", "Saw", "Triangle", "Square", "Sine", "Sample & hold", "Smoothed S&H"];
/** Filter types (VOICES.md:336; vcf21.py:60). */
export const OWN_FILTER_TYPES: readonly string[] = ["DJ", "LP 12", "HP 12", "BP", "Notch", "LP 24", "HP 24"];
/** Effect types (VOICES.md:339; vcf21.py:59). */
export const OWN_FX_TYPES: readonly string[] = ["Soft", "Hard", "Fold", "Wavefold", "Ring", "Comb", "Chorus"];
/** Step-drummer pitch-row destinations, bits 1-3 of byte 5 (vcf21.py:84, :90; VOICES.md:528). */
export const OWN_SD_DESTS: readonly string[] = ["Pitch", "OSC 2", "WAVE", "FM", "MIX", "Env → filter", "SHAPE", "Decay"];
/** Granular note modes (VOICES.md:127-133). */
export const OWN_GRAIN_MODES: readonly string[] = ["Pitch", "Slicer", "Stretch"];
/** The 4-operator FM's 16 algorithms (fmeng.py:82-98; VOICES.md:171-188). */
export const OWN_FM_ALGORITHMS: readonly string[] = [
  "4→3→2→1 (stack)", "3+4→2→1", "4→1, 3→2→1", "4→3→1, 2→1", "Two stacks", "4→1, 2, 3", "4→3; 2, 1", "Organ",
  "Kick", "Snare", "Metal", "Tom", "Bell", "Tubular bell", "Strings", "Ensemble",
];
/** The 4-operator FM's 24 ratios (fmeng.py:54); a ratio byte p picks RATIOS[p × 24 >> 7]. */
export const OWN_FM_RATIOS: readonly number[] = [0.5, 0.71, 1, 1.41, 1.5, 2, 2.5, 3, 3.5, 4, 4.24, 5, 5.5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
/** Matrix sources, knob order (modmx.py:5-8; VOICES.md:470-479). */
export const OWN_MATRIX_SOURCES: readonly string[] = ["Velocity", "Note", "Random", "LFO 2", "Envelope 2", "Drum hit", "Pattern position", "Stepped random"];

export interface OwnFlags {
  /** Bit 0: the engine is on. */
  on: boolean;
  /** Bit 1: the oscillator source (oscillator, VA-drum, granular). */
  oscillator: boolean;
  /** Bits 2-3: the engine nibble. */
  engineBits: number;
  /** Bit 4: two oscillators. */
  dual: boolean;
  /** Bit 5: chain order (off: filter, VCA, effect; on: VCA, effect, filter). */
  route: boolean;
  /** Bits 6-7, not described upstream; kept. */
  rest: number;
}

export function ownFlags(b: number): OwnFlags {
  return { on: (b & 1) !== 0, oscillator: (b & 2) !== 0, engineBits: (b >> 2) & 3, dual: (b & 0x10) !== 0, route: (b & 0x20) !== 0, rest: b >> 6 };
}

export function ownFlagsByte(f: OwnFlags): number {
  return (f.on ? 1 : 0) | (f.oscillator ? 2 : 0) | ((f.engineBits & 3) << 2) | (f.dual ? 0x10 : 0) | (f.route ? 0x20 : 0) | ((f.rest & 3) << 6);
}

/** The engine from the flags (patchtool.py:68-73), refined by the FM and wavetable blocks (sd_app.html customColour). */
export function ownEngine(flags: number, fmOn: boolean, wavetableOn: boolean): OwnEngine {
  if (!(flags & 1)) return "off";
  if (!(flags & 2)) return flags & 4 ? "fx-seq" : flags & 8 ? "sample" : "line";
  if (flags & 4) return "va-drum";
  if (flags & 8) return "granular";
  return fmOn ? "fm" : wavetableOn ? "wavetable" : "osc";
}

// ── The 34 codes ─────────────────────────────────────────────────────────────────────────────

export type OwnDisplay =
  | { kind: "plain" }
  /** Stored signed, −64..63. */
  | { kind: "bipolar" }
  | { kind: "enum"; labels: readonly string[]; /** A type knob: this many equal zones over 0..127 (type = zones × p >> 7). */ zones?: number }
  /** WAVE: a continuous morph, 0 sine, 42 triangle, 84 saw, 126 square (VOICES.md:110). */
  | { kind: "morph" }
  | { kind: "text"; text: string };

export type OwnController = { cc: number } | { nrpn: [msb: number, lsb: number] };

export interface OwnParam {
  code: number;
  /** patchtool.py's short name, e.g. "filt". */
  id: string;
  name: string;
  min: number;
  max: number;
  default: number;
  display: OwnDisplay;
  controller?: OwnController;
  /** What the code means on the granular engine, which reuses codes 17-34 (VOICES.md:379-390, vcf21.py:132). */
  granular?: { name: string; min: number; max: number; display?: OwnDisplay; note?: string };
  note?: string;
}

const B = { kind: "bipolar" } as const;
const P = { kind: "plain" } as const;
const p = (code: number, id: string, name: string, min: number, max: number, def: number, display: OwnDisplay, controller?: OwnController, extra: Partial<OwnParam> = {}): OwnParam =>
  ({ code, id, name, min, max, default: def, display, ...(controller ? { controller } : {}), ...extra });
const g = (name: string, min: number, max: number, extra: { display?: OwnDisplay; note?: string } = {}): OwnParam["granular"] => ({ name, min, max, ...extra });

/**
 * Codes 1..34. Ranges: −64..63 for the bipolar codes, 0..127 otherwise, SHAPE / SHAPE 2 0..100
 * (modmx.ranges, the knob clamps of the final builds). Defaults: vcf21.DEFAULTS after use_neutral,
 * use_dualui and use_lfosync, DEFAULTS_V2 after use_osc4 (vcf21.py:67, :251, :365, :450, :746).
 * CC / NRPN: VOICES.md:696-730.
 */
export const OWN_PARAMS: readonly OwnParam[] = [
  p(1, "filt", "Filter", -64, 63, 0, B, { cc: 74 }),
  p(2, "res", "Resonance", 0, 127, 0, P, { cc: 71 }),
  p(3, "envf", "Envelope → filter", -64, 63, 0, B, { cc: 79 }),
  p(4, "lfof", "LFO → filter", -64, 63, 0, B, { nrpn: [4, 4] }),
  p(5, "atk", "Attack", 0, 127, 0, P, { cc: 73 }),
  p(6, "dec", "Decay", 0, 127, 0, P, { cc: 75 }),
  p(7, "sus", "Sustain", 0, 127, 127, P, { cc: 70 }),
  p(8, "rel", "Release", 0, 127, 0, P, { cc: 72 }),
  p(9, "fxamt", "Effect amount", 0, 127, 0, P, { cc: 91 }),
  p(10, "gain", "VCA gain", 0, 127, 0, P, { cc: 59 }, { note: "up to +18 dB with saturation (VOICES.md:337)" }),
  p(11, "lrate", "LFO speed", -64, 63, 20, B, { nrpn: [0, 76] }, { note: "right of centre free, left synced to the tempo (VOICES.md:338, lfosync.py)" }),
  p(12, "lfov", "LFO → level", -64, 63, 0, B, { nrpn: [4, 12] }),
  p(13, "fxtype", "Effect type", 0, 127, 0, { kind: "enum", labels: OWN_FX_TYPES, zones: 7 }, { nrpn: [4, 13] }, { note: "a type knob: wide zones, one per type (vcf21.py:58)" }),
  p(14, "note2", "Second note", 0, 127, 60, P, undefined, { note: "set by each note played, not a knob (patchtool.py:30)" }),
  p(15, "enva", "Envelope → level", -64, 63, 63, B, { nrpn: [4, 15] }),
  p(16, "ftype", "Filter type", 0, 127, 0, { kind: "enum", labels: OWN_FILTER_TYPES, zones: 7 }, { nrpn: [4, 16] }, { note: "a type knob: wide zones, one per type (vcf21.py:58)" }),
  p(17, "tune", "TUNE", -64, 63, 0, B, { cc: 26 }, { granular: g("Pitch", -24, 24, { note: "±24 semitones" }) }),
  p(18, "fine", "FINE", -64, 63, 0, B, { cc: 27 }, { granular: g("Grain size", -64, 63, { note: "5–500 ms" }) }),
  p(19, "wave", "WAVE", 0, 126, 0, { kind: "morph" }, { cc: 20 }, { granular: g("Position", 0, 126), note: "on the sample engine, the stereo width; on the wavetable, the position" }),
  p(20, "shape", "SHAPE", 0, 100, 50, P, { cc: 21 }, { granular: g("Density", 0, 100, { note: "1–16 grains" }), note: "on the wavetable, the warp" }),
  p(21, "lfop", "LFO → pitch", -64, 63, 0, B, { nrpn: [4, 21] }, { granular: g("Scan", -64, 63, { note: "frozen at the centre" }) }),
  p(22, "envp", "Envelope → pitch", -64, 63, 0, B, { nrpn: [4, 22] }, { granular: g("Envelope → position", -64, 63) }),
  p(23, "envw", "Envelope → shape", -64, 63, 0, B, { nrpn: [4, 23] }, { granular: g("Scan zone", -64, 63) }),
  p(24, "lfow", "LFO → shape", -64, 63, 0, B, { nrpn: [4, 24] }, { granular: g("LFO → position", -64, 63) }),
  p(25, "envm", "Envelope → morph", -64, 63, 0, B, { nrpn: [4, 25] }, {
    granular: g("Source", -1, 63, { note: "the capture or a drum's sample (VOICES.md:135)" }),
    note: "on the sample engine, the sample number −1..63 (modmx.py:22)",
  }),
  p(26, "lfom", "LFO → morph", -64, 63, 0, B, { nrpn: [4, 26] }, { granular: g("Note mode", 0, 2, { display: { kind: "enum", labels: OWN_GRAIN_MODES } }) }),
  p(27, "tune2", "TUNE 2", -64, 63, 0, B, { cc: 37 }, { granular: g("LFO → size", -64, 63) }),
  p(28, "fine2", "FINE 2", -64, 63, 0, B, { cc: 39 }, { granular: g("Fine", -64, 63, { note: "±1 semitone" }) }),
  p(29, "wave2", "WAVE 2", 0, 126, 0, { kind: "morph" }, { cc: 30 }, { granular: g("Stereo spread", 0, 126) }),
  p(30, "shape2", "SHAPE 2", 0, 100, 50, P, { cc: 31 }, { granular: g("Window", 0, 100) }),
  p(31, "mix", "MIX OSC 1 ↔ OSC 2", 0, 127, 64, P, { cc: 52 }),
  p(32, "bitsync", "BITSYNC", 0, 127, 0, P, { nrpn: [4, 32] }, { note: "sync and bitwise zones: none, sync, xor, or, nor, and, nand (vcf21.py:68)" }),
  p(33, "fm", "FM", 0, 127, 64, P, { nrpn: [4, 33] }, {
    granular: g("Position spread", 0, 127),
    note: "64 = none in Beta 5.33 (right OSC 2 → OSC 1, left OSC 1 → OSC 2); 0 = none before (oscmod.py:13-15)",
  }),
  p(34, "ring", "RING", 0, 127, 0, P, { cc: 54 }, { granular: g("Reverse / pitch spread", -64, 63, { note: "left: reversed grains; right: pitch spread" }) }),
];

export function ownParam(code: number): OwnParam {
  const q = OWN_PARAMS[code - 1];
  if (!q || q.code !== code) throw new Error(`no own-synth code ${code}`);
  return q;
}

// ── The record ───────────────────────────────────────────────────────────────────────────────

/** A block after byte 64: absent (no tag), or present with its check byte right or wrong. */
export type BlockState = "absent" | "ok" | "bad-check";

export interface MatrixSlot {
  source: string;
  /** The stored knob position: 0 = off, then 16 steps per destination. */
  position: number;
  /** The destination's code (1..34), or null when off or past the list. */
  destination: number | null;
  /** 0..15: the first step is the destination with no amount (VOICES.md:483-485). */
  amountStep: number;
}

export interface OwnPatch {
  /** "ok": magic and sum right; "bad-sum": magic right, sum wrong (the device refuses to load it). */
  state: "ok" | "bad-sum";
  flags: OwnFlags;
  engine: OwnEngine;
  stepDrummer: { enabled: boolean; destination: number; byte: number };
  /** Codes 1..34, as signed bytes (index 0 = code 1). */
  codes: number[];
  /** Byte 41: 1, or 2 when byte 42 holds the LFO shape. */
  version: number;
  /** Byte 42 when version 2; version 1 loads the reverse saw (mpatch.py:57-60). */
  lfoShape: number | null;
  /** Bytes 44..59; the device ignores it, patchtool keeps it. Empty when unnamed (0xFF). */
  name: string;
  matrix: { state: BlockState; slots: MatrixSlot[]; params: number[] };
  /** The sequenceable knobs' destinations (page 4) and the non-sequenceable ones; 0 = a free slot. */
  page4: { state: BlockState; codes: number[] };
  nonSeq: { state: BlockState; codes: number[] };
  /** The 4-operator FM block; version 3 means the parameters are in the 8-operator record. */
  fm: { state: BlockState; version: number; on: boolean; params: number[] };
  voice: { state: BlockState; mode: number; glide: number; detune: number };
  oneOsc: { state: BlockState; values: number[] };
  oscMod: { state: BlockState; depths: number[] };
  wavetable: { state: BlockState; on: boolean; frames: number; frameIds: number[] };
  /** The padding as read, 172 bytes (a short padding is extended with 0xFF). Build starts from it. */
  raw: Uint8Array;
}

const s8 = (v: number): number => (v >= 128 ? v - 256 : v);
const u8 = (v: number): number => v & 0xff;
const sum = (b: Uint8Array, from: number, to: number, start = 0): number => {
  let s = start;
  for (let i = from; i < to; i++) s += b[i] ?? 0;
  return s;
};

export function isOwnPatch(pad: Uint8Array): boolean {
  return pad.length >= 42 && pad[0] === 0x43 && pad[1] === 0x54 && pad[2] === 0x4d && pad[3] === 0x31;
}

/** "empty" (no magic), "ok", or "bad-sum" (patchtool.py:63-65). */
export function ownPatchState(pad: Uint8Array): "empty" | "ok" | "bad-sum" {
  if (!isOwnPatch(pad)) return "empty";
  return (sum(pad, SUM_FROM, SUM_TO) & 0xff) === pad[SUM_AT] ? "ok" : "bad-sum";
}

/**
 * The matrix's 33 destinations in knob-page order (modmx.dests over the final builds' rows:
 * page 1 without code 14, page 2 as before use_osc4, page 3 as before use_osc2pg2;
 * vcf21.py:173 + :438, :448, :330). Inferred from the builders, not checked on a device.
 */
export const OWN_MATRIX_DESTINATIONS: readonly number[] = [
  5, 8, 15, 3, 1, 2, 11, 9, 7, 6, 12, 4, 16, 10, 13,
  17, 20, 22, 23, 21, 24, 19, 26, 18, 31, 32, 25,
  27, 30, 33, 28, 29, 34,
];
const ZONE = 16;

function tagged(pad: Uint8Array, at: number, tag: readonly number[]): boolean {
  return tag.every((t, i) => pad[at + i] === t);
}

/** Blocks with a check byte = 0x5A + the bytes before it (modmx.py:620-622, p4dest.py:13, fmeng.py:20, oscmod.py:9, wtui.py:397-399). */
function blockState(pad: Uint8Array, at: number, len: number, tag: readonly number[]): BlockState {
  if (!tagged(pad, at, tag)) return "absent";
  return (sum(pad, at, at + len - 1, 0x5a) & 0xff) === pad[at + len - 1] ? "ok" : "bad-check";
}

const bytes = (pad: Uint8Array, at: number, n: number): number[] => Array.from(pad.subarray(at, at + n));

function readName(pad: Uint8Array): string {
  const n = pad.subarray(OWN_NAME_AT, OWN_NAME_AT + OWN_NAME_LEN);
  return n.length === OWN_NAME_LEN && n.every((c) => c >= 32 && c < 127) ? String.fromCharCode(...n).trimEnd() : "";
}

/** Decodes a padding (or a .ctm file); null when it carries no CTM1 record. */
export function parseOwnPatch(pad: Uint8Array): OwnPatch | null {
  const st = ownPatchState(pad);
  if (st === "empty") return null;
  const raw = new Uint8Array(OWN_PAD_LEN).fill(0xff);
  raw.set(pad.subarray(0, OWN_PAD_LEN));
  const flagsByte = raw[4] ?? 0, sd = raw[5] ?? 0;
  const codes = Array.from({ length: OWN_CODES }, (_, i) => s8(raw[CODE0 + i] ?? 0));
  const version = raw[41] ?? 0;

  const M = OWN_BLOCKS.matrix;
  const mState = blockState(raw, M.at, M.len, [0x4d, 0x58, 1]);
  const slots: MatrixSlot[] = OWN_MATRIX_SOURCES.map((source, k) => {
    const position = mState === "absent" ? 0 : (raw[M.at + 3 + 2 * k] ?? 0) | ((raw[M.at + 4 + 2 * k] ?? 0) << 8);
    const zone = position > 0 ? Math.floor((position - 1) / ZONE) : -1;
    return { source, position, destination: zone >= 0 ? (OWN_MATRIX_DESTINATIONS[zone] ?? null) : null, amountStep: position > 0 ? (position - 1) % ZONE : 0 };
  });

  const P4 = OWN_BLOCKS.page4, NS = OWN_BLOCKS.nonSeq, F = OWN_BLOCKS.fm, V = OWN_BLOCKS.voice;
  const O1 = OWN_BLOCKS.oneOsc, OM = OWN_BLOCKS.oscMod, W = OWN_BLOCKS.wavetable;
  const fState = tagged(raw, F.at, [0x46, 0x4d]) ? ((sum(raw, F.at, F.at + F.len - 1, 0x5a) & 0xff) === raw[F.at + F.len - 1] ? "ok" : "bad-check") : "absent";
  const vMode = (raw[V.at + 1] ?? 0) - 0x50;
  const vState: BlockState = raw[V.at] === 0xb6 ? (vMode >= 0 && vMode < OWN_VOICE_MODES.length ? "ok" : "bad-check") : "absent";
  const wState = blockState(raw, W.at, W.len, [0xb7]);
  const fmOn = fState === "ok" && raw[F.at + 3] === 1;
  const wtOn = wState === "ok" && raw[W.at + 1] === 1;

  return {
    state: st,
    flags: ownFlags(flagsByte),
    engine: ownEngine(flagsByte, fmOn, wtOn),
    stepDrummer: { enabled: (sd & 1) !== 0, destination: (sd >> 1) & 7, byte: sd },
    codes,
    version,
    lfoShape: version === 2 ? (raw[42] ?? 0) : null,
    name: readName(raw),
    matrix: { state: mState, slots, params: mState === "absent" ? [] : bytes(raw, M.at + 19, 4) },
    page4: { state: blockState(raw, P4.at, P4.len, [0x50, 0x34, 1]), codes: bytes(raw, P4.at + 3, 8) },
    nonSeq: { state: blockState(raw, NS.at, NS.len, [0x4e, 0x53, 1]), codes: bytes(raw, NS.at + 3, 8) },
    fm: { state: fState, version: raw[F.at + 2] ?? 0, on: raw[F.at + 3] === 1, params: bytes(raw, F.at + 4, 16) },
    voice: { state: vState, mode: vMode, glide: raw[V.at + 2] ?? 0, detune: raw[V.at + 3] ?? 0 },
    oneOsc: { state: blockState(raw, O1.at, O1.len, [0xc5]), values: bytes(raw, O1.at + 1, 6).map(s8) },
    oscMod: { state: blockState(raw, OM.at, OM.len, [0xc4]), depths: bytes(raw, OM.at + 1, 6).map(s8) },
    wavetable: { state: wState, on: raw[W.at + 1] === 1, frames: raw[W.at + 2] ?? 0, frameIds: bytes(raw, W.at + 3, 9) },
    raw,
  };
}

/**
 * Writes the decoded fields back over `p.raw` and returns the 172 bytes. Sums and check bytes are
 * redone only where the stored one was right, so a damaged record stays damaged byte for byte.
 */
export function buildOwnPatch(p: OwnPatch): Uint8Array {
  const b = p.raw.slice();
  b[4] = ownFlagsByte(p.flags);
  b[5] = (p.stepDrummer.byte & ~0x0f) | (p.stepDrummer.enabled ? 1 : 0) | ((p.stepDrummer.destination & 7) << 1);
  p.codes.forEach((v, i) => { b[CODE0 + i] = u8(v); });
  b[41] = u8(p.version);
  if (p.version === 2 && p.lfoShape !== null) b[42] = u8(p.lfoShape);
  if (p.state === "ok") b[SUM_AT] = sum(b, SUM_FROM, SUM_TO) & 0xff;
  if (p.name !== readName(p.raw)) {
    for (let i = 0; i < OWN_NAME_LEN; i++) b[OWN_NAME_AT + i] = p.name ? (p.name.charCodeAt(i) || 32) & 0x7f : 0xff;
  }
  const check = (at: number, len: number, st: BlockState): void => { if (st === "ok") b[at + len - 1] = sum(b, at, at + len - 1, 0x5a) & 0xff; };
  const M = OWN_BLOCKS.matrix;
  if (p.matrix.state !== "absent") {
    p.matrix.slots.forEach((s, k) => { b[M.at + 3 + 2 * k] = s.position & 0xff; b[M.at + 4 + 2 * k] = (s.position >> 8) & 0xff; });
    p.matrix.params.forEach((v, i) => { b[M.at + 19 + i] = u8(v); });
    check(M.at, M.len, p.matrix.state);
  }
  /** Values after a block's tag of `tagLen` bytes; the check byte redone when it was right. */
  const put = (block: keyof typeof OWN_BLOCKS, tagLen: number, vals: readonly number[], st: BlockState): void => {
    if (st === "absent") return;
    const { at, len } = OWN_BLOCKS[block];
    vals.forEach((v, i) => { b[at + tagLen + i] = u8(v); });
    check(at, len, st);
  };
  put("page4", 3, p.page4.codes, p.page4.state);
  put("nonSeq", 3, p.nonSeq.codes, p.nonSeq.state);
  put("oneOsc", 1, p.oneOsc.values, p.oneOsc.state);
  put("oscMod", 1, p.oscMod.depths, p.oscMod.state);
  const F = OWN_BLOCKS.fm;
  if (p.fm.state !== "absent") {
    b[F.at + 2] = u8(p.fm.version);
    if (p.fm.on !== (b[F.at + 3] === 1)) b[F.at + 3] = p.fm.on ? 1 : 0;
    p.fm.params.forEach((v, i) => { b[F.at + 4 + i] = u8(v); });
    check(F.at, F.len, p.fm.state);
  }
  const V = OWN_BLOCKS.voice;
  if (p.voice.state === "ok") { b[V.at + 1] = 0x50 + p.voice.mode; b[V.at + 2] = u8(p.voice.glide); b[V.at + 3] = u8(p.voice.detune); }
  const W = OWN_BLOCKS.wavetable;
  if (p.wavetable.state !== "absent") {
    if (p.wavetable.on !== (b[W.at + 1] === 1)) b[W.at + 1] = p.wavetable.on ? 1 : 0;
    b[W.at + 2] = u8(p.wavetable.frames);
    p.wavetable.frameIds.forEach((v, i) => { b[W.at + 3 + i] = u8(v); });
    check(W.at, W.len, p.wavetable.state);
  }
  return b;
}

// ── The 8-operator FM record ─────────────────────────────────────────────────────────────────

export interface Fm8Record {
  state: "ok" | "bad-sum";
  /** 216 parameters: 8 operators × 24 at 24 k, the pitch envelope at 192, the globals at 200 (fm8.py:7-20). */
  params: number[];
  algorithm: number;
  feedback: number;
  transpose: number;
  noise: number;
  /** Output level (0..99) of each operator. */
  levels: number[];
}

/** The record "FM8" 1, 216 parameters, a 16-bit sum (0x5A38 + the parameters); null when not one. */
export function parseFm8Record(rec: Uint8Array): Fm8Record | null {
  if (rec.length < FM8_PARAMS + 6 || rec[0] !== 0x46 || rec[1] !== 0x4d || rec[2] !== 0x38 || rec[3] !== 1) return null;
  const params = Array.from(rec.subarray(4, 4 + FM8_PARAMS));
  const stored = (rec[4 + FM8_PARAMS] ?? 0) | ((rec[5 + FM8_PARAMS] ?? 0) << 8);
  const G = 200;
  return {
    state: (sum(rec, 4, 4 + FM8_PARAMS, FM8_SUM0) & 0xffff) === stored ? "ok" : "bad-sum",
    params, algorithm: params[G] ?? 0, feedback: params[G + 1] ?? 0, transpose: (params[G + 3] ?? 24) - 24, noise: params[G + 11] ?? 0,
    levels: Array.from({ length: 8 }, (_, k) => params[24 * k + 16] ?? 0),
  };
}

// ── Display ──────────────────────────────────────────────────────────────────────────────────

/** The value as a person reads it. `granular` picks the granular meaning of codes 17..34. */
export function ownDisplayValue(code: number, value: number, engine: OwnEngine): string {
  const q = ownParam(code);
  const d = engine === "granular" && q.granular?.display ? q.granular.display : q.display;
  switch (d.kind) {
    case "bipolar": return value > 0 ? `+${value}` : value < 0 ? `−${-value}` : "0";
    case "enum": {
      const i = d.zones ? Math.min(d.labels.length - 1, (d.zones * Math.max(0, value)) >> 7) : value;
      return d.labels[i] ?? String(value);
    }
    case "morph": {
      const shapes = ["Sine", "Triangle", "Saw", "Square"];
      const k = Math.min(2, Math.floor(value / 42)), f = (value - 42 * k) / 42;
      return f <= 0.05 ? shapes[k]! : f >= 0.95 ? shapes[k + 1]! : `${shapes[k]} → ${shapes[k + 1]} ${Math.round(f * 100)} %`;
    }
    case "text": return d.text;
    default: return engine === "granular" && q.granular && q.granular.min < 0 && value !== 0 ? (value > 0 ? `+${value}` : `−${-value}`) : String(value);
  }
}

export interface OwnRow {
  code?: number;
  label: string;
  value: number | string;
  text: string;
  min?: number;
  max?: number;
  tip?: string;
}
export interface OwnPage { title: string; rows: OwnRow[] }

const codeRow = (patch: OwnPatch, code: number, label?: string): OwnRow => {
  const q = ownParam(code);
  const gran = patch.engine === "granular" ? q.granular : undefined;
  const v = patch.codes[code - 1] ?? 0;
  const ctl = q.controller ? ("cc" in q.controller ? `CC ${q.controller.cc}` : `NRPN ${q.controller.nrpn[0]}:${q.controller.nrpn[1]}`) : "no CC";
  const note = gran?.note ?? q.note;
  return {
    code, label: label ?? gran?.name ?? q.name, value: v, text: ownDisplayValue(code, v, patch.engine),
    min: gran?.min ?? q.min, max: gran?.max ?? q.max,
    tip: `Code ${code} (${q.id}), record byte ${CODE0 + code - 1}, ${ctl}, ${gran?.min ?? q.min}…${gran?.max ?? q.max}.${note ? ` ${note}.` : ""}`,
  };
};

const codeName = (c: number): string => (c >= 1 && c <= OWN_CODES ? ownParam(c).name : c === 0 ? "free" : `code ${c}`);

/**
 * The patch as pages of rows for a read-only view: the engine page, the knob pages that engine
 * uses (VOICES.md:324-448), and the blocks the record carries. Layout follows the parameters, not a
 * particular build's knob order (the order changed in Beta 5.33).
 */
export function ownPatchPages(patch: OwnPatch, fm8: Fm8Record | null = null): OwnPage[] {
  const e = patch.engine, vaDrum = e === "va-drum";
  const pages: OwnPage[] = [];
  const engineRows: OwnRow[] = [
    { label: "Engine", value: e, text: OWN_ENGINE_NAMES[e], tip: `Flags byte ${patch.raw[4]}: on, oscillator source and engine bits (patchtool.py:68-73).` },
    { label: "Oscillators", value: patch.flags.dual ? 2 : 1, text: patch.flags.dual ? "Two" : "One" },
    { label: "Chain order", value: patch.flags.route ? 1 : 0, text: patch.flags.route ? "VCA, effect, filter" : "Filter, VCA, effect" },
    { label: "Step-drummer", value: patch.stepDrummer.byte, text: patch.stepDrummer.enabled ? `On, pitch row → ${OWN_SD_DESTS[patch.stepDrummer.destination]}` : "Off" },
    { label: "LFO shape", value: patch.lfoShape ?? -1, text: patch.lfoShape === null ? "Reverse saw (version 1 record)" : (OWN_LFO_SHAPES[patch.lfoShape] ?? `shape ${patch.lfoShape}`) },
    patch.voice.state === "ok"
      ? { label: "Voice mode", value: patch.voice.mode, text: `${OWN_VOICE_MODES[patch.voice.mode]}, glide ${patch.voice.glide}, detune ${patch.voice.detune}`, tip: "Glide 0 = none, up to about 2 s; detune up to ±50 cents (VOICES.md:243-246)." }
      : { label: "Voice mode", value: -1, text: "Not stored (the device keeps its current mode)" },
  ];
  if (vaDrum) engineRows.push({ label: "Velocity → envelopes", value: patch.flags.engineBits >> 1, text: patch.flags.engineBits & 2 ? "On" : "Off" });
  pages.push({ title: "Engine", rows: engineRows });
  if (e === "off" || e === "fx-seq") return pages;

  const vcaLabels: Record<number, string> = vaDrum ? { 7: "Pitch decay", 8: "Filter decay", 11: "Noise level" } : {};
  pages.push({ title: "VCA-VCF", rows: [5, 6, 7, 8, 15, 12, 3, 4, 1, 16, 2, 10, 11, 9, 13].map((c) => codeRow(patch, c, vcaLabels[c])) });
  if (e === "line") return pages;

  if (e === "granular") {
    pages.push({ title: "Granular", rows: [17, 19, 21, 18, 20, 23, 24, 22, 28, 33, 34, 29, 30, 26, 27, 25].map((c) => codeRow(patch, c)) });
  } else {
    const osc1 = e === "sample" ? [17, 18, 19, 25] : [17, 18, 19, 20, 22, 21, 25, 23, 26, 24];
    const labels: Record<number, string> = e === "sample" ? { 19: "Stereo width", 25: "Sample" } : e === "wavetable" ? { 19: "Position", 20: "Warp" } : {};
    pages.push({ title: "OSC 1", rows: osc1.map((c) => codeRow(patch, c, labels[c])) });
    if (patch.flags.dual || e === "fm") {
      pages.push({ title: "OSC 2", rows: [27, 28, 29, 30, 31, 33, 34, 32].map((c) => codeRow(patch, c, e === "wavetable" && c === 29 ? "Position 2" : undefined)) });
    }
    const om = patch.oscMod;
    if (patch.flags.dual && om.state !== "absent") {
      const n = ["LFO → MIX", "Envelope → MIX", "LFO → RING", "Envelope → RING", "LFO → FM", "Envelope → FM"];
      pages.push({ title: "OSC mod", rows: om.depths.map((v, i) => ({ label: n[i]!, value: v, text: String(v), min: -64, max: 63, tip: `Record byte ${OWN_BLOCKS.oscMod.at + 1 + i} (oscmod.py:9); check ${om.state}.` })) });
    }
    const so = patch.oneOsc;
    if (!patch.flags.dual && so.state !== "absent") {
      // Value k → DSP word SO_MAP[k] = SX_OFF + (sub: 0 level, 1 LFO, 2 env; noise: 4 level, 5 LFO, 6 env) (oscmod.py:41, vcf21_dsp.py:437).
      const n = ["LFO → sub", "LFO → noise", "Noise level", "Envelope → noise", "Sub level", "Envelope → sub"];
      pages.push({ title: "Sub & noise", rows: so.values.map((v, i) => ({ label: n[i]!, value: v, text: String(v), min: -64, max: 63, tip: `Record byte ${OWN_BLOCKS.oneOsc.at + 1 + i}; order from oscmod.py:41 (SO_MAP); levels are stored −64..63 for 0..127 (oscmod.py:42); check ${so.state}.` })) });
    }
  }

  pages.push({ title: "Modulation", rows: [5, 6, 7, 8, 11, 4, 12, 21, 15, 3, 22, 23, 24, 26, 25].map((c) => codeRow(patch, c, vcaLabels[c])) });

  const mx = patch.matrix;
  pages.push({
    title: "Matrix",
    rows: mx.state === "absent"
      ? [{ label: "Matrix", value: 0, text: "Not stored (loads with every source off)" }]
      : [
          ...mx.slots.map((s) => ({
            label: s.source, value: s.position,
            text: s.position === 0 ? "Off" : s.destination === null ? `position ${s.position}` : `${codeName(s.destination)}, amount ${s.amountStep}/15`,
            tip: `Stored position ${s.position}: 0 off, then 16 steps per destination in knob-page order (modmx.py:10-12). Destination order inferred from the builders; check ${mx.state}.`,
          })),
          ...["LFO 2 shape × rate", "Envelope 2 attack × decay", "Drum × decay", "Stepped random rate"].map((label, i) => ({
            label, value: mx.params[i] ?? 0, text: String(mx.params[i] ?? 0), tip: "Shift + K4 / K5 / K6 / K8 of the matrix page: zones of 32 (modmx.py:16-17)." })),
        ],
  });

  const assign = (title: string, blk: { state: BlockState; codes: number[] }): void => {
    if (blk.state === "absent") return;
    pages.push({ title, rows: blk.codes.map((c, k) => ({ label: `K${k + 1}`, value: c, text: codeName(c), tip: `Check ${blk.state}.` })) });
  };
  assign("Sequenceable knobs", patch.page4);
  assign("Non-sequenceable knobs", patch.nonSeq);

  if (e === "fm" || patch.fm.state !== "absent") {
    const f = patch.fm;
    if (f.version === 3) {
      pages.push({
        title: "FM (8 operators)",
        rows: fm8
          ? [
              { label: "Algorithm", value: fm8.algorithm, text: String(fm8.algorithm + 1), tip: "0–15 the 4-operator engine's, 16–47 the DX7's 1–32 (fm8.py:16)." },
              { label: "Feedback", value: fm8.feedback, text: String(fm8.feedback) },
              { label: "Transpose", value: fm8.transpose, text: `${fm8.transpose > 0 ? "+" : ""}${fm8.transpose} st` },
              { label: "Noise", value: fm8.noise, text: String(fm8.noise) },
              ...fm8.levels.map((l, k) => ({ label: `Operator ${k + 1} level`, value: l, text: String(l), min: 0, max: 99 })),
              { label: "Record", value: fm8.state, text: fm8.state === "ok" ? "Sum right" : "Sum wrong" },
            ]
          : [{ label: "Record", value: 0, text: "Not found (the bank has no 8-operator record for this slot)" }],
      });
    } else if (f.state !== "absent") {
      const P_ = f.params;
      pages.push({
        title: "FM",
        rows: [
          { label: "FM", value: f.on ? 1 : 0, text: f.on ? "On" : "Off", tip: `Block version ${f.version}, check ${f.state} (fmeng.py:20).` },
          ...[0, 1, 2, 3].map((k) => ({ label: `Op ${k + 1} ratio`, value: P_[k] ?? 0, text: `× ${OWN_FM_RATIOS[((P_[k] ?? 0) * 24) >> 7]}` })),
          ...[0, 1, 2, 3].map((k) => ({ label: `Op ${k + 1} level`, value: P_[4 + k] ?? 0, text: String(P_[4 + k] ?? 0) })),
          ...[0, 1, 2, 3].map((k) => ({ label: `Op ${k + 1} attack`, value: P_[8 + k] ?? 0, text: String(P_[8 + k] ?? 0), tip: "Version 2: centre = attack 0, right longer attack, left percussive with its own decay (fmeng.py:670-672)." })),
          { label: "Algorithm", value: P_[12] ?? 0, text: OWN_FM_ALGORITHMS[(P_[12] ?? 0) >> 3] ?? String(P_[12]) },
          { label: "Feedback", value: P_[13] ?? 0, text: String(P_[13] ?? 0) },
          { label: "Noise", value: P_[14] ?? 0, text: String(P_[14] ?? 0) },
          { label: "Release", value: P_[15] ?? 0, text: String(P_[15] ?? 0) },
        ],
      });
    }
  }

  const w = patch.wavetable;
  if (w.state !== "absent") {
    pages.push({
      title: "Wavetable",
      rows: [
        { label: "Wavetable", value: w.on ? 1 : 0, text: w.on ? "On" : "Off", tip: `Check ${w.state} (wtui.py:16).` },
        { label: "Frames", value: w.frames, text: String(w.frames) },
        ...w.frameIds.slice(0, Math.min(9, w.frames)).map((f, i) => ({
          label: `Frame ${i + 1}`, value: f,
          text: f < 144 ? `Nova table ${Math.floor(f / 9) + 1}, frame ${(f % 9) + 1}` : `Sample ${f - 144}`,
          tip: "A Nova table's frame (table × 9 + frame) or a sample's single cycle (144 + sample) (wtui.py:10-11).",
        })),
      ],
    });
  }
  return pages;
}

// ── A synthetic record, for tests and fixtures ──────────────────────────────────────────────

/** Codes 1..34 of a new patch in the SD app (sd_app.html CTM_DEF = patchtool.py:42 DEFAULTS). */
const SD_APP_DEFAULTS: readonly number[] = [0, 0, 0, 0, 0, 0, 127, 0, 0, 0, 40, 0, 0, 60, 63, 0, 0, 0, 0, 50, 0, 0, 0, 0, 0, 0, 0, 0, 0, 50, 64, 0, 0, 0];

/** The initial patch as the CIRCUIT-HACKS SD app makes it (sd_app.html ctmNew): the oscillator, version 2, triangle LFO. */
export function initOwnPatchBytes(): Uint8Array {
  const b = new Uint8Array(OWN_PAD_LEN).fill(0xff);
  b.set([0x43, 0x54, 0x4d, 0x31, 3, 0]);
  SD_APP_DEFAULTS.forEach((v, i) => { b[CODE0 + i] = v; });
  b[41] = 2; b[42] = 2;
  b[SUM_AT] = sum(b, SUM_FROM, SUM_TO) & 0xff;
  return b;
}

/** Appends a block's check byte (0x5A + the bytes before it). Used to build synthetic records. */
export function sealOwnBlock(pad: Uint8Array, block: keyof typeof OWN_BLOCKS): void {
  const { at, len } = OWN_BLOCKS[block];
  pad[at + len - 1] = sum(pad, at, at + len - 1, 0x5a) & 0xff;
}

/** Redoes the record's sum (byte 40). */
export function sealOwnPatch(pad: Uint8Array): void {
  pad[SUM_AT] = sum(pad, SUM_FROM, SUM_TO) & 0xff;
}

/** An 8-operator FM record with its sum, from 216 parameters. */
export function fm8RecordBytes(params: readonly number[]): Uint8Array {
  if (params.length !== FM8_PARAMS) throw new Error(`an 8-operator record has ${FM8_PARAMS} parameters`);
  const r = new Uint8Array(FM8_REC_LEN).fill(0xff);
  r.set([0x46, 0x4d, 0x38, 1]); r.set(params, 4);
  const s = params.reduce((a, v) => a + v, FM8_SUM0);
  r[4 + FM8_PARAMS] = s & 0xff; r[5 + FM8_PARAMS] = (s >> 8) & 0xff;
  return r;
}

// ── Registry: what each byte of the record is, and how far we trust it ───────────────────────

export interface OwnField { id: string; offset: number; size: number; status: "verified" | "partial" | "unknown"; evidence: string }

const DOC = "CIRCUIT-HACKS builder code, not checked against a device save by us";
/** The 172 bytes of the padding, in order. All `partial` or `unknown`: read-only in this app. */
export const OWN_FIELDS: readonly OwnField[] = [
  { id: "magic", offset: 0, size: 4, status: "partial", evidence: `"CTM1": patchtool.py:27, mpatch.py:39; ${DOC}` },
  { id: "flags", offset: 4, size: 1, status: "partial", evidence: "patchtool.py:32, :68-73; engine refined by the FM / wavetable blocks (sd_app.html customColour)" },
  { id: "stepDrummer", offset: 5, size: 1, status: "partial", evidence: "vcf21.py:84 (bit 0 on, bits 1-3 destination)" },
  { id: "codes", offset: 6, size: 34, status: "partial", evidence: "patchtool.py:27-30; ranges modmx.py:145-153; CC/NRPN VOICES.md:696-730" },
  { id: "sum", offset: 40, size: 1, status: "partial", evidence: "sum of bytes 4..39 (patchtool.py:63-65)" },
  { id: "version", offset: 41, size: 1, status: "partial", evidence: "1, or 2 with the LFO shape (mpatch.py:57-60)" },
  { id: "lfoShape", offset: 42, size: 1, status: "partial", evidence: "mpatch.py:57-60; order vcf21.py:589-629" },
  { id: "reserved43", offset: 43, size: 1, status: "unknown", evidence: "not described upstream" },
  { id: "name", offset: 44, size: 16, status: "partial", evidence: "patchtool.py:28 (kept by the tool, ignored by the device)" },
  { id: "reserved60", offset: 60, size: 4, status: "unknown", evidence: "not described upstream" },
  { id: "matrix", offset: 64, size: 24, status: "partial", evidence: "modmx.py:31, :616-625; destination order inferred from vcf21 rows" },
  { id: "page4", offset: 88, size: 12, status: "partial", evidence: "p4dest.py:13, :32" },
  { id: "fm", offset: 100, size: 21, status: "partial", evidence: "fmeng.py:20, :44, :47; version 3 = fm8store.py:3-6" },
  { id: "reserved121", offset: 121, size: 5, status: "unknown", evidence: "not described upstream (projects keep their sum at 124..125: projsyn.py:118-128)" },
  { id: "voice", offset: 126, size: 4, status: "partial", evidence: "vmode.py:14-15; mode codes poly.py:194-201" },
  { id: "nonSeq", offset: 130, size: 12, status: "partial", evidence: "p4dest.py:34, :62-65" },
  { id: "oneOsc", offset: 142, size: 8, status: "partial", evidence: "oscmod.py:40-52; value order inferred from SO_MAP" },
  { id: "wavetable", offset: 150, size: 13, status: "partial", evidence: "wtui.py:16, :397-399" },
  { id: "oscMod", offset: 163, size: 8, status: "partial", evidence: "oscmod.py:9, :30" },
  { id: "reserved171", offset: 171, size: 1, status: "unknown", evidence: "not described upstream" },
];
