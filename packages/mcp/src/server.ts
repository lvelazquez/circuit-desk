// The Circuit Desk MCP server: the project service as tools. Headless for now (P3): it works on
// files directly. When the desktop app exists it will forward to the running app instead.
// Numbers are 1-based as on the device: steps 1–32, patterns 1–8, scenes 1–16.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { DIRECTIONS, ProjectService, ServiceError, SocketClient, SYNC_RATES, TRACKS, UnsafeWriteError, type ServiceMethod } from "@circuit-desk/core-service";
import { DRUM_TRACKS, NOTE_TRACKS } from "@circuit-desk/ncs";

export const VERSION = "0.1.0";

const project = z.string().describe('Id from open_project, e.g. "p1"');
const track = z.enum(TRACKS);
const noteTrack = z.enum(NOTE_TRACKS);
const drumTrack = z.enum(DRUM_TRACKS);
const pattern = z.number().int().min(1).max(8).describe("Pattern 1–8");
const step = z.number().int().min(1).max(32).describe("Step 1–32");
const probability = z.number().int().min(0).max(7).describe("0–7; 7 = always plays");
const source = z.enum(["scenes", "current"]).optional().describe("scenes: the saved scene chain (default when any scene is saved); current: the pattern chains the project was saved with");
const repeats = z.number().int().min(1).max(64).optional().describe("How many times the sequence plays; default 1");
const note = z.object({
  note: z.number().int().min(0).max(127).describe("MIDI note number, 60 = C4"),
  velocity: z.number().int().min(1).max(127),
  gate: z.number().int().min(1).max(96).describe("Length in sixths of a step: 6 = one step, 96 = 16 steps"),
  micro: z.number().int().min(0).max(5).default(0).describe("Start offset in sixths of a step"),
});
const chain = z.object({ first: pattern, last: pattern });
const channels = z.array(z.number().int().min(1).max(16)).length(8).optional()
  .describe("MIDI channel 1–16 per track, in the order Synth 1, Synth 2, MIDI 1, MIDI 2, Drum 1–4; default the Circuit's: 1, 2, 3, 4, 10, 10, 10, 10");
const drumNotes = z.array(z.number().int().min(0).max(127)).length(4).optional()
  .describe("The note each drum track plays, Drum 1–4; default the Circuit's: 60, 62, 64, 65");
/** The service's MIDI map from the tools' two optional lists (either one alone keeps the other's default). */
const midiMap = (c?: number[], d?: number[]) => (c || d ? { midi: { ...(c ? { channels: c } : {}), ...(d ? { drumNotes: d } : {}) } } : {});

function ok(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

/** Tool failures the caller can fix come back as tool errors; anything else is a bug and is thrown. */
async function run(f: () => unknown): Promise<CallToolResult> {
  try { return ok(await f()); } catch (e) {
    if (e instanceof ServiceError || e instanceof UnsafeWriteError) return { isError: true, content: [{ type: "text", text: e.message }] };
    throw e;
  }
}

const changes = (r: { offset: number; length: number; field: string }[]) => ({
  changed: r.length ? r.map((c) => `${c.field} (${c.length} B at 0x${c.offset.toString(16)})`) : "nothing: the project already had these values",
});

const READ = { readOnlyHint: true, openWorldHint: false } as const;
/** Writes to a removable card: replaces files there (each backed up first). */
const CARD_WRITE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true } as const;
const EDIT = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

type Async<T> = { [K in ServiceMethod]: T[K & keyof T] extends (...a: infer A) => infer R ? (...a: A) => Promise<Awaited<R>> : never };

/**
 * Calls go to the running app when its socket answers (so edits show there at once), otherwise to
 * the files directly. Project ids belong to whichever side opened the project.
 */
export function backend(local: ProjectService, socket: string | null) {
  let client: SocketClient | null = null;
  const remote = async (): Promise<SocketClient | null> => {
    if (!socket) return null;
    if (client?.isOpen) return client;
    client = await SocketClient.connect(socket);
    return client;
  };
  const svc = new Proxy({} as Async<ProjectService>, {
    get: (_t, method: string) => async (...args: unknown[]) => {
      const c = await remote();
      if (c) return c.call(method as ServiceMethod, args);
      return (local[method as ServiceMethod] as (...a: unknown[]) => unknown).apply(local, args);
    },
  });
  return { svc, via: async (): Promise<"app" | "files"> => ((await remote()) ? "app" : "files"), close: () => client?.close() };
}

export function createServer(service = new ProjectService(), opts: { socket?: string | null } = {}): McpServer {
  const { svc, via } = backend(service, opts.socket === undefined ? service.paths.socket : opts.socket);
  const server = new McpServer({ name: "circuit-desk", version: VERSION }, {
    instructions: [
      "Reads, edits and exports Novation Circuit Tracks projects (.ncs).",
      "Open a project first; edits stay in memory (with undo) until save_copy, which writes a new file to the copies folder. Project tools never write to the SD card or to the original file.",
      "Card tools (card_*, sample_import*) are the only ones that write to a mounted SD card or a local pack copy; own_synth_restore writes a local pack copy only. Each write is two steps: a *_plan tool (reads only) returns what would be written, backed up and removed, and a token; then the write tool needs confirm: true and that token. Show the plan to the user and get their approval before calling a write tool. Every replaced file is backed up first; card_restore undoes a write.",
      "When the Circuit Desk app is running, tools work on the projects open in it and edits show there at once; otherwise they work on the files (see the connection tool).",
      "Numbers are 1-based as on the device. Notes, steps, scenes and chains are confirmed on a device; project settings (tempo, swing, scale, mixer, FX, drum sounds) are editable but read from strong evidence short of a device check, so each change reports its status. Synth patches are editable the same way (partial until a device dump matches).",
      "Stored notes are relative to the project's scale root: the root transposes every note track as it plays.",
    ].join(" "),
  });

  server.registerTool("connection", {
    title: "Connection",
    description: "Whether tools are working through the running Circuit Desk app (edits show in its window) or directly on the files.",
    inputSchema: {}, annotations: READ,
  }, () => run(async () => ({ via: await via(), socket: service.paths.socket })));

  server.registerTool("list_projects", {
    title: "List projects",
    description: `Lists the .ncs projects in a folder (default: the library, ${service.paths.library}), with their pack and stored name.`,
    inputSchema: { folder: z.string().optional().describe("Folder to search, recursively") },
    annotations: READ,
  }, ({ folder }) => run(() => svc.listProjects(folder)));

  server.registerTool("open_project", {
    title: "Open project",
    description: "Opens a project file and returns its id and summary: tracks with notes, saved scenes, CIRCUIT-HACKS data. Opening the same file again returns the same id.",
    inputSchema: { path: z.string().describe("Path to an .ncs file") },
    annotations: READ,
  }, ({ path }) => run(async () => svc.summary((await svc.openProject(path)).id)));

  server.registerTool("list_open_projects", {
    title: "List open projects", description: "The projects open in this session, with their number of edits.", inputSchema: {}, annotations: READ,
  }, () => run(() => svc.openProjects()));

  server.registerTool("close_project", {
    title: "Close project", description: "Closes a project. Unsaved edits are lost.", inputSchema: { project }, annotations: WRITE,
  }, ({ project: id }) => run(async () => { await svc.closeProject(id); return { closed: id }; }));

  server.registerTool("get_project", {
    title: "Project summary", description: "Summary of an open project, including how many edits it has.", inputSchema: { project }, annotations: READ,
  }, ({ project: id }) => run(() => svc.summary(id)));

  server.registerTool("get_pattern", {
    title: "Get pattern",
    description: "The steps of one pattern that hold notes or hits, with the pattern's first/last step and sync rate. Note tracks: up to 6 notes per step. Drum tracks: velocity, probability, micro-steps.",
    inputSchema: { project, track, pattern },
    annotations: READ,
  }, ({ project: id, track: t, pattern: p }) => run(() => svc.getPattern(id, t, p)));

  server.registerTool("set_steps", {
    title: "Set note steps",
    description: "Replaces the notes of the listed steps of a Synth or MIDI pattern; steps not listed are untouched. An empty notes list clears the step. Returns the byte ranges that changed.",
    inputSchema: {
      project, track: noteTrack, pattern,
      steps: z.array(z.object({ step, notes: z.array(note).max(6).describe("At most 6 notes per step"), probability: probability.optional() })).min(1),
    },
    annotations: EDIT,
  }, ({ project: id, track: t, pattern: p, steps }) => run(async () => changes(await svc.setSteps(id, t, p, steps))));

  server.registerTool("set_drum_steps", {
    title: "Set drum steps",
    description: "Sets the listed steps of a drum pattern; steps not listed are untouched. velocity 0 removes the hit.",
    inputSchema: {
      project, track: drumTrack, pattern,
      steps: z.array(z.object({
        step,
        velocity: z.number().int().min(0).max(127).describe("0 = no hit"),
        probability: probability.optional(),
        microSteps: z.array(z.number().int().min(1).max(6)).min(1).max(6).optional().describe("Which sixths of the step sound, e.g. [1, 4] for a flam; default [1]"),
      })).min(1),
    },
    annotations: EDIT,
  }, ({ project: id, track: t, pattern: p, steps }) => run(async () => changes(await svc.setDrumSteps(id, t, p, steps))));

  server.registerTool("apply_edits", {
    title: "Apply several step edits at once",
    description: "Several note-step and drum-step edits, on any tracks and patterns, as ONE undoable change (a group move, a paste). Same rules as set_steps and set_drum_steps; a drum step with velocity 0 is cleared completely. Nothing is written if any edit is refused.",
    inputSchema: {
      project,
      edits: z.array(z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("notes"), track: noteTrack, pattern, steps: z.array(z.object({ step, notes: z.array(note).max(6), probability: probability.optional() })).min(1) }),
        z.object({ kind: z.literal("drums"), drum: drumTrack, pattern, steps: z.array(z.object({
          step, velocity: z.number().int().min(0).max(127).describe("0 = no hit"), probability: probability.optional(),
          microSteps: z.array(z.number().int().min(1).max(6)).min(1).max(6).optional(),
          sampleFlip: z.number().int().min(0).max(254).nullable().optional().describe("The drum's sample slot for this hit; null = the track's own sample"),
        })).min(1) }),
      ])).min(1),
    },
    annotations: EDIT,
  }, ({ project: id, edits }) => run(async () => changes(await svc.applyEdits(id, edits))));

  server.registerTool("get_automation", {
    title: "Get automation lanes",
    description: "The automation lanes of one pattern that hold any value: per lane its number, what it drives (Synth: macros 1–8, then level, reverb send, delay send, pan; MIDI: template knobs 1–8, then the same four; drums: pitch, decay, distortion, EQ, then level, reverb send, delay send, pan) and its 192 points (32 steps × 6, null = no point). Also the names of every lane.",
    inputSchema: { project, track, pattern },
    annotations: READ,
  }, ({ project: id, track: t, pattern: p }) => run(() => svc.getAutomation(id, t, p)));

  server.registerTool("set_automation", {
    title: "Set automation points",
    description: "Sets points of one automation lane. A point is a step (1–32), a sixth of that step (1–6, default 1) and a value 0–127, or null to remove it. A value holds until the next point. With clear: true the lane is emptied first, so the points become the whole lane; clear: true with no points removes the lane's automation. Returns the byte ranges that changed.",
    inputSchema: {
      project, track, pattern,
      lane: z.number().int().min(1).max(12).describe("Lane 1–12 for Synth and MIDI tracks, 1–8 for drums (see get_automation for what each drives)"),
      points: z.array(z.object({
        step,
        micro: z.number().int().min(1).max(6).optional().describe("Which sixth of the step, 1–6 (default 1)"),
        value: z.number().int().min(0).max(127).nullable().describe("0–127, or null to remove the point"),
      })),
      clear: z.boolean().optional().describe("Empty the lane first"),
    },
    annotations: EDIT,
  }, ({ project: id, track: t, pattern: p, lane, points, clear }) => run(async () => changes(await svc.setAutomation(id, t, p, lane, points, { clear: clear ?? false }))));

  server.registerTool("set_pattern_settings", {
    title: "Set pattern length, rate and direction",
    description: "Sets a pattern's first and last step (its length), its sync rate (the length of one step) and its play direction.",
    inputSchema: {
      project, track, pattern, firstStep: step.optional(), lastStep: step.optional(), syncRate: z.enum(SYNC_RATES).optional().describe("1/16 is the default; T = triplet"),
      direction: z.enum(DIRECTIONS).optional().describe("ping-pong alternates direction on each play; random picks a step at random for every step"),
    },
    annotations: EDIT,
  }, ({ project: id, track: t, pattern: p, ...s }) => run(async () => changes(await svc.setPatternSettings(id, t, p, {
    ...(s.firstStep !== undefined ? { firstStep: s.firstStep } : {}), ...(s.lastStep !== undefined ? { lastStep: s.lastStep } : {}), ...(s.syncRate !== undefined ? { syncRate: s.syncRate } : {}),
    ...(s.direction !== undefined ? { direction: s.direction } : {}),
  }))));

  server.registerTool("clear_pattern", {
    title: "Clear pattern",
    description: "Empties a pattern as one undoable edit: every step's notes or hits removed (probability back to always) and every automation lane emptied. Its first/last step, sync rate and direction are kept.",
    inputSchema: { project, track, pattern },
    annotations: WRITE,
  }, ({ project: id, track: t, pattern: p }) => run(async () => changes(await svc.clearPattern(id, t, p))));

  server.registerTool("copy_pattern", {
    title: "Copy pattern",
    description: "Copies a pattern over another, as one undoable edit: its steps, its settings (first/last step, sync rate, direction) and its automation lanes. Both tracks must be of the same kind: Synth 1/2, MIDI 1/2 or Drum 1–4. What was in the destination is replaced.",
    inputSchema: { project, fromTrack: track, fromPattern: pattern, toTrack: track, toPattern: pattern },
    annotations: WRITE,
  }, ({ project: id, fromTrack, fromPattern, toTrack, toPattern }) => run(async () => changes(await svc.copyPattern(id, fromTrack, fromPattern, toTrack, toPattern))));

  server.registerTool("duplicate_pattern", {
    title: "Duplicate pattern",
    description: "Copies a pattern into another pattern of the same track, as one undoable edit: into `to` when given, otherwise into the next empty pattern after it (no notes, hits or automation), wrapping from 8 to 1. Returns the pattern it went to.",
    inputSchema: { project, track, pattern, to: pattern.optional().describe("Pattern 1–8 to copy into; default: the next empty one") },
    annotations: WRITE,
  }, ({ project: id, track: t, pattern: p, to }) => run(async () => {
    const r = await svc.duplicatePattern(id, t, p, to);
    return { pattern: r.pattern, ...changes(r.changed) };
  }));

  server.registerTool("get_settings", {
    title: "Get project settings",
    description: "The project's name, tempo, swing, scale (root 0–11 with C = 0, type 0–15 with names), and sound settings: reverb, delay, the 8 reverb and delay sends (Synth 1, Synth 2, Drum 1–4, MIDI 1, MIDI 2), FX bypass, the sidechains, levels and pans of Synth 1, Synth 2, MIDI 1, MIDI 2, and the four drums (sample 0–63, level, pitch, decay, distortion, EQ, pan). Raw values 0–127 unless named otherwise; 64 is the centre of pans, pitch and EQ.",
    inputSchema: { project },
    annotations: READ,
  }, ({ project: id }) => run(() => svc.settings(id)));

  const v127 = z.number().int().min(0).max(127);
  const list = (n: number) => z.array(v127.nullable()).max(n).optional();
  server.registerTool("set_settings", {
    title: "Set project settings",
    description: "Changes any subset of the project settings (see get_settings). In lists, null leaves an entry as it is. The scale root transposes every note track as it plays. Returns the byte ranges that changed, each with how far its reading is trusted.",
    inputSchema: {
      project,
      name: z.string().max(32).optional(),
      tempo: z.number().int().min(40).max(240).optional(),
      swing: z.number().int().min(20).max(80).optional().describe("Percent; 50 = straight"),
      scale: z.object({ root: z.number().int().min(0).max(11).optional(), type: z.number().int().min(0).max(15).optional() }).optional(),
      reverb: z.object({ type: z.number().int().min(0).max(5).optional(), decay: v127.optional(), damping: v127.optional(), sends: list(8) }).optional(),
      delay: z.object({ time: v127.optional(), sync: z.number().int().min(0).max(35).optional(), feedback: v127.optional(), width: v127.optional(), ratio: z.number().int().min(0).max(12).optional(), slew: v127.optional(), sends: list(8) }).optional(),
      fxBypass: z.boolean().optional(),
      levels: list(4).describe("Synth 1, Synth 2, MIDI 1, MIDI 2"),
      pans: list(4).describe("Synth 1, Synth 2, MIDI 1, MIDI 2; 64 = centre"),
      sidechains: z.array(z.object({ source: z.number().int().min(0).max(4).optional().describe("1–4 = Drum 1–4 as 0–3; 4 = off"), attack: v127.optional(), hold: v127.optional(), decay: v127.optional(), depth: v127.optional() }).nullable()).max(4).optional(),
      drums: z.array(z.object({ sample: z.number().int().min(0).max(63).optional(), level: v127.optional(), pitch: v127.optional(), decay: v127.optional(), distortion: v127.optional(), eq: v127.optional(), pan: v127.optional() }).nullable()).max(4).optional(),
    },
    annotations: EDIT,
  }, ({ project: id, name, tempo, swing, scale, ...sound }) => run(async () => {
    // Drop absent keys (the service takes only what is given); nulls inside lists mean "leave as is".
    const given = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
    return changes(await svc.setSettings(id, given({ name, tempo, swing, scale: scale && given(scale), sound: given({
      ...sound, reverb: sound.reverb && given(sound.reverb), delay: sound.delay && given(sound.delay),
      sidechains: sound.sidechains?.map((c) => c && given(c)), drums: sound.drums?.map((d) => d && given(d)),
    }) })));
  }));

  server.registerTool("get_scenes", {
    title: "Get scenes and chains", description: "The scene chain, the current pattern chain of each track, and the 16 scenes with their chains.", inputSchema: { project }, annotations: READ,
  }, ({ project: id }) => run(() => svc.getScenes(id)));

  server.registerTool("set_chain", {
    title: "Set chain",
    description: 'Sets the scene chain (target "scenes", scenes 1–16) or a track\'s current pattern chain (patterns 1–8).',
    inputSchema: { project, target: z.union([z.literal("scenes"), track]), first: z.number().int().min(1).max(16), last: z.number().int().min(1).max(16) },
    annotations: EDIT,
  }, ({ project: id, target, first, last }) => run(async () => changes(await svc.setChain(id, target, first, last))));

  server.registerTool("set_scene", {
    title: "Set scene",
    description: "Sets the pattern chain of the named tracks in a scene (other tracks keep theirs) and marks the scene saved.",
    inputSchema: { project, scene: z.number().int().min(1).max(16), chains: z.partialRecord(track, chain) },
    annotations: EDIT,
  }, ({ project: id, scene, chains }) => run(async () => changes(await svc.setScene(id, scene, chains))));

  server.registerTool("undo", {
    title: "Undo", description: "Undoes the last edit of a project.", inputSchema: { project }, annotations: WRITE,
  }, ({ project: id }) => run(async () => ({ undone: await svc.undo(id) })));

  server.registerTool("redo", {
    title: "Redo", description: "Redoes the last undone edit.", inputSchema: { project }, annotations: WRITE,
  }, ({ project: id }) => run(async () => ({ redone: await svc.redo(id) })));

  server.registerTool("diff_vs_original", {
    title: "Changes since opening", description: "Every byte range that differs from the file as opened, labelled with its field and how far that field is trusted.", inputSchema: { project }, annotations: READ,
  }, ({ project: id }) => run(() => svc.diffVsOriginal(id)));

  server.registerTool("validate", {
    title: "Validate",
    description: "Checks the project as it would be saved: CIRCUIT-HACKS checksum, no unverified field changed. Also lists what an export would not carry over.",
    inputSchema: { project }, annotations: READ,
  }, ({ project: id }) => run(() => svc.validate(id)));

  server.registerTool("get_sequencer_mods", {
    title: "Get CIRCUIT-HACKS step mods",
    description: "A pattern's CIRCUIT-HACKS sequencer data as the release candidates (RC4) read it: each modified step's frequency (plays on the last of every n plays), random-mutate level and dynamics level, and the pattern's play order, arpeggiator and chain rule. Partial: not checked on a device; the official firmware ignores it.",
    inputSchema: { project, track, pattern }, annotations: READ,
  }, ({ project: id, track: t, pattern: p }) => run(() => svc.getSequencerMods(id, t, p)));

  server.registerTool("set_step_mods", {
    title: "Set CIRCUIT-HACKS step mods",
    description: "Sets a step's CIRCUIT-HACKS mods as one undoable edit (the step needs a note or hit). frequency 1–8: the step plays on the last of every n plays (1 = always). mutate: note tracks 0–7 = off, octave 6 %, scale note 6 %, both 6 %, scale 12 %, octave 12 %, scale 25 %, octave 25 % + scale 50 %; drums 0–3 = off, neighbouring sample 25 %, sample 8 away 25 %, either 12 % each. dynamics 0–7 = off, drunk (timing), drunk + accents, accents, dragging + accents, dragging, balanced velocity, accent velocity. Release-candidate (RC4) layout; betas 5.3+ and Alpha 7 read mutate and dynamics differently. Partial: not checked on a device.",
    inputSchema: { project, track, pattern, step, frequency: z.number().int().min(1).max(8).optional(), mutate: z.number().int().min(0).max(7).optional(), dynamics: z.number().int().min(0).max(7).optional() },
    annotations: EDIT,
  }, ({ project: id, track: t, pattern: p, step: s, frequency, mutate, dynamics }) => run(async () => changes(await svc.setStepMods(id, t, p, s, {
    ...(frequency !== undefined ? { frequency } : {}), ...(mutate !== undefined ? { mutate } : {}), ...(dynamics !== undefined ? { dynamics } : {}),
  }))));

  server.registerTool("set_play_order", {
    title: "Set CIRCUIT-HACKS play order",
    description: "A pattern's own CIRCUIT-HACKS play order, as one undoable edit. fractal: steps 1, then 1 2, then 1 2 3, up to the whole pattern. deconstructed: the diagonals of each 4 × 4 half. off: the stock direction. An order sets the direction to forward. Partial: not checked on a device; the official firmware plays it forward.",
    inputSchema: { project, track, pattern, order: z.enum(["off", "fractal", "deconstructed"]) }, annotations: EDIT,
  }, ({ project: id, track: t, pattern: p, order }) => run(async () => changes(await svc.setPlayOrder(id, t, p, order))));

  server.registerTool("set_arpeggiator", {
    title: "Set CIRCUIT-HACKS arpeggiator",
    description: "A Synth or MIDI pattern's CIRCUIT-HACKS arpeggiator, as one undoable edit: steps with two or more notes play them one at a time. rate null follows the pattern's sync rate. Only while on: spread 0–3 (none, 1 octave up, 1 up and 1 down, 2 up and 1 down), octaveEvery 0–3 (after each pass, every note, every 3, every 4), groove 0–3 (none, note and dotted note, swing 2:1, every note twice), reset 0–3 (none, after 1, 3 or 5 notes of the next pass). Partial: not checked on a device; the official firmware ignores it.",
    inputSchema: {
      project, track: noteTrack, pattern, on: z.boolean().optional(),
      order: z.enum(["up", "down", "pingpong", "random", "fractal", "deconstructed"]).optional(), rate: z.enum(SYNC_RATES).nullable().optional(),
      spread: z.number().int().min(0).max(3).optional(), octaveEvery: z.number().int().min(0).max(3).optional(), groove: z.number().int().min(0).max(3).optional(), reset: z.number().int().min(0).max(3).optional(),
    },
    annotations: EDIT,
  }, ({ project: id, track: t, pattern: p, ...edit }) => run(async () => changes(await svc.setArpeggiator(id, t, p, Object.fromEntries(Object.entries(edit).filter(([, v]) => v !== undefined))))));

  server.registerTool("get_chain_settings", {
    title: "Get CIRCUIT-HACKS chain settings",
    description: "The release candidates' (RC4) chain mode, each scene's flag and repeats, and, when the project holds beta data that rules out writing them, why. Pattern rules are in get_sequencer_mods. Partial: not checked on a device.",
    inputSchema: { project }, annotations: READ,
  }, ({ project: id }) => run(() => svc.getChainSettings(id)));

  server.registerTool("set_chain_rule", {
    title: "Set CIRCUIT-HACKS chain rule",
    description: "A pattern's release-candidate (RC4) chain rule, as one undoable edit: play it `times` times (1–8), then jump to pattern `then`; the next time to `orElse` when given. rule null removes it. Rules run with chain mode on (set_chain_mode; scenes: set_scene_chain_settings). Betas from 5.59 and Alpha 7 use pattern groups instead and ignore these. Partial: not checked on a device.",
    inputSchema: { project, track, pattern, rule: z.object({ times: z.number().int().min(1).max(8), then: z.number().int().min(1).max(8), orElse: z.number().int().min(1).max(8).nullable().optional() }).nullable() },
    annotations: EDIT,
  }, ({ project: id, track: t, pattern: p, rule }) => run(async () => changes(await svc.setChainRule(id, t, p, rule && { times: rule.times, then: rule.then, orElse: rule.orElse ?? null }))));

  server.registerTool("set_chain_mode", {
    title: "Set CIRCUIT-HACKS chain mode",
    description: "Turns the release candidates' chain mode of the project on or off (every track follows its patterns' chain rules), as one undoable edit. Partial: not checked on a device.",
    inputSchema: { project, on: z.boolean() }, annotations: EDIT,
  }, ({ project: id, on }) => run(async () => changes(await svc.setChainMode(id, on))));

  server.registerTool("set_scene_chain_settings", {
    title: "Set CIRCUIT-HACKS scene chain mode and repeats",
    description: "Whether a scene follows the chain rules, and how many times (1–8) it plays before the next scene (release candidates), as one undoable edit. Partial: not checked on a device.",
    inputSchema: { project, scene: z.number().int().min(1).max(16), chainMode: z.boolean().optional(), repeats: z.number().int().min(1).max(8).optional() }, annotations: EDIT,
  }, ({ project: id, scene, chainMode, repeats }) => run(async () => changes(await svc.setSceneChainSettings(id, scene, { ...(chainMode !== undefined ? { chainMode } : {}), ...(repeats !== undefined ? { repeats } : {}) }))));

  server.registerTool("firmware", {
    title: "Firmware",
    description: "Which firmware the user's Circuit Tracks runs (Novation official or CIRCUIT-HACKS), and the ones known. With `set`, chooses it: this changes validation and preview, never the bytes kept. The app remembers the user's choice.",
    inputSchema: { set: z.enum(["official", "circuit-hacks", "circuit-hacks-beta"]).optional().describe("The firmware to choose") }, annotations: EDIT,
  }, ({ set }) => run(async () => { if (set) await svc.setFirmware(set); return svc.firmware(); }));

  server.registerTool("list_pack_patches", {
    title: "List pack patches",
    description: "The synth patch banks of the project's pack: bank, record, name, category, and whether a record also holds a CIRCUIT-HACKS own-synth patch. Read-only.",
    inputSchema: { project }, annotations: READ,
  }, ({ project: id }) => run(() => svc.packPatches(id)));

  const synth = z.union([z.literal(1), z.literal(2)]).describe("Synth 1 or 2");

  server.registerTool("get_patch", {
    title: "Get synth patch",
    description: "Synth 1 or 2's patch as raw values by parameter id (Novation's Synth Patch Format, e.g. filter.frequency, osc1.wave, macro3.a.destination; 64 = 0 on bipolar ones), its name, any stored values outside the guide's ranges, and how far the patch layout is trusted (partial until a device dump matches).",
    inputSchema: { project, synth }, annotations: READ,
  }, ({ project: id, synth: s }) => run(() => svc.getPatch(id, s)));

  server.registerTool("set_patch_params", {
    title: "Set synth patch parameters",
    description: "Changes parameters (by id, raw values as in get_patch) and optionally the name (16 printable ASCII characters) of Synth 1 or 2's patch, as one undoable edit. Only changed bytes are written; values are checked against the guide's ranges. Patch fields are partial: edits go to copies. Returns the changed byte ranges, each named by parameter.",
    inputSchema: {
      project, synth,
      changes: z.record(z.string(), z.number().int().min(0).max(127)).describe('e.g. {"filter.frequency": 60, "osc1.wave": 13}'),
      name: z.string().max(16).optional(),
    },
    annotations: EDIT,
  }, ({ project: id, synth: s, changes: c, name }) => run(async () => changes(await svc.setPatchParams(id, s, c, name))));

  server.registerTool("load_pack_patch", {
    title: "Load a pack patch into a synth",
    description: "Copies a patch from the project's pack (bank and record as in list_pack_patches) into Synth 1 or 2, as one undoable edit. The pack's files are never written.",
    inputSchema: { project, synth, bank: z.number().int().min(0).max(63), record: z.number().int().min(0).max(7) },
    annotations: EDIT,
  }, ({ project: id, synth: s, bank, record }) => run(async () => changes(await svc.loadPackPatch(id, s, bank, record))));

  const midiTrack = z.union([z.literal(1), z.literal(2)]).describe("MIDI 1 or 2");

  server.registerTool("list_own_synth_patches", {
    title: "List own-synth example patches",
    description: "CIRCUIT-HACKS' example patches for its own synth on MIDI 1 / 2: id, name and engine.",
    inputSchema: {}, annotations: READ,
  }, () => run(() => svc.ownSynthExamples()));

  server.registerTool("set_own_synth", {
    title: "Set a MIDI track's own synth",
    description: "Writes an example patch (id from list_own_synth_patches) into the project as MIDI 1 or 2's CIRCUIT-HACKS own synth, or with patch null removes the saved one (a device then keeps the sound it had). One undoable edit; only the own-synth blocks change. Only CIRCUIT-HACKS firmware reads them. The layout is partial: read from the firmware's builder, not checked on a device; edits go to copies.",
    inputSchema: { project, track: midiTrack, patch: z.string().nullable() },
    annotations: EDIT,
  }, ({ project: id, track: t, patch }) => run(async () => changes(patch === null ? await svc.removeOwnSynth(id, t) : await svc.writeOwnSynth(id, t, patch))));

  const backupFile = z.string().describe("An own-synth backup file (*.ownsynth.json), e.g. the path own_synth_backup returned");
  const entry = z.number().int().min(0).describe("A patch's index in the backup (from own_synth_backup_list)");

  server.registerTool("own_synth_backup", {
    title: "Back up own-synth patches",
    description: `Backs up every CIRCUIT-HACKS own-synth patch under a folder (a card copy, a pack folder, or a folder of .ncs projects: pack slots and the MIDI 1 / 2 synths saved in projects) to a new file in ${service.paths.exports}/Own synth. Reads the folder only; nothing is sent to a device.`,
    inputSchema: { folder: z.string().describe("A card copy, a Tracks folder, a pack folder (NN_Name) or a folder of .ncs files") }, annotations: WRITE,
  }, ({ folder }) => run(() => svc.ownSynthBackup(folder)));

  server.registerTool("own_synth_backup_list", {
    title: "List an own-synth backup",
    description: "The patches an own-synth backup file holds: index, where each came from, name and engine.",
    inputSchema: { file: backupFile }, annotations: READ,
  }, ({ file }) => run(() => svc.ownSynthBackupList(file)));

  server.registerTool("load_own_synth_backup", {
    title: "Set a MIDI track's own synth from a backup",
    description: "Writes a backed-up patch into an open project as MIDI 1 or 2's CIRCUIT-HACKS own synth. One undoable edit; only the own-synth blocks change. The layout is partial (not checked on a device); edits go to copies.",
    inputSchema: { project, track: midiTrack, file: backupFile, entry }, annotations: EDIT,
  }, ({ project: id, track: t, file, entry: n }) => run(async () => changes(await svc.loadOwnSynthBackup(id, t, file, n))));

  const restore = {
    file: backupFile,
    pack: z.string().describe("A local pack copy (from card_list or copy_pack_local); cards are refused"),
    from: z.string().optional().describe("Which pack of the backup to restore, when it holds more than one"),
    slots: z.array(z.number().int().min(0).max(127)).optional().describe("Only these slots (0–127); default all of that pack's"),
    entry: entry.optional(),
    toSlot: z.number().int().min(0).max(127).optional().describe("With entry: the slot to put that one patch in"),
    replace: z.boolean().optional().describe("Overwrite slots that hold something else; default: skip them"),
  };
  /** The service's restore options from the tools' optional fields. */
  const restoreOptions = (o: { from?: string | undefined; slots?: number[] | undefined; entry?: number | undefined; toSlot?: number | undefined; replace?: boolean | undefined }) => ({
    ...(o.from !== undefined ? { from: o.from } : {}), ...(o.slots ? { slots: o.slots } : {}), ...(o.entry !== undefined ? { entry: o.entry } : {}),
    ...(o.toSlot !== undefined ? { toSlot: o.toSlot } : {}), ...(o.replace ? { replace: true } : {}),
  });

  server.registerTool("own_synth_restore_plan", {
    title: "Plan an own-synth restore",
    description: "Reads only. What restoring a backup into a local pack copy would do: each slot (written, replaced, unchanged or skipped, and why), the bank files written and backed up, and the token own_synth_restore needs. The synth patches in the banks are not changed.",
    inputSchema: restore, annotations: READ,
  }, ({ file, pack, ...o }) => run(() => svc.ownSynthRestorePlan(file, pack, restoreOptions(o))));

  server.registerTool("own_synth_restore", {
    title: "Restore own-synth patches into a local pack copy",
    description: "Restores as own_synth_restore_plan planned, with the same backup, temporary-file write and read-back as card_write; card_restore undoes it. Local pack copies only: never a card or a device. Needs confirm: true and the plan's token.",
    inputSchema: { ...restore, confirm: z.literal(true).describe("Must be true: the user has seen the plan and approved this write"), token: z.string().min(1) },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, ({ file, pack, confirm: c, token: t, ...o }) => run(() => svc.ownSynthRestore(file, pack, { ...restoreOptions(o), confirm: c, token: t })));

  server.registerTool("export_patch_syx", {
    title: "Export synth patch as .syx",
    description: "Writes Synth 1 or 2's patch as a single-patch .syx file (Novation's portable format: one 'Replace current patch' message) to the project's exports folder. Writes a file only; nothing is sent to a device.",
    inputSchema: { project, synth }, annotations: WRITE,
  }, ({ project: id, synth: s }) => run(() => svc.exportPatchSyx(id, s)));

  server.registerTool("get_fields", {
    title: "Get raw fields",
    description: "The file's field registry: offset, size, how far each field is trusted (verified / partial / unknown) and the evidence, with raw bytes for small fields.",
    inputSchema: { project, field: z.string().optional().describe("One field id, e.g. tempo") }, annotations: READ,
  }, ({ project: id, field }) => run(() => svc.fields(id, field)));

  server.registerTool("save_copy", {
    title: "Save a copy",
    description: `Writes the project, with its edits, to a new file in ${service.paths.copies}. Never overwrites a file and never writes to the card.`,
    inputSchema: { project, fileName: z.string().optional().describe("Base name for the copy; a time stamp is added") }, annotations: WRITE,
  }, ({ project: id, fileName }) => run(async () => ({ path: await svc.saveCopy(id, fileName) })));

  server.registerTool("export_midi", {
    title: "Export MIDI",
    description: `Writes a multitrack MIDI file (one track per Circuit track, tempo, scene markers) to ${service.paths.exports}. Channels and drum notes default to the Circuit's.`,
    inputSchema: { project, source, repeats, channels, drumNotes }, annotations: WRITE,
  }, ({ project: id, source: s, repeats: r, channels: c, drumNotes: d }) => run(() => svc.exportMidi(id, { ...(s ? { source: s } : {}), ...(r ? { repeats: r } : {}), ...midiMap(c, d) })));

  server.registerTool("export_als", {
    title: "Export Ableton Live set",
    description: `Writes an Ableton Live 12 set to ${service.paths.exports}: Session rows per scene and per pattern, and the arrangement laid out in time.`,
    inputSchema: {
      project, source, repeats, channels,
      drumNotes: drumNotes.describe("With instruments none: the note each drum track plays (Live's kit keeps its own keys)"),
      arrangement: z.boolean().optional().describe("Also fill the Arrangement view; default true"),
      instruments: z.enum(["live", "none"]).optional().describe("live (default): Live's starter kit and synths, drums on the kit's keys; none: empty tracks on the Circuit's own notes, to route to the Circuit"),
    },
    annotations: WRITE,
  }, ({ project: id, source: s, repeats: r, arrangement, instruments, channels: c, drumNotes: d }) => run(() => svc.exportAls(id, {
    ...(s ? { source: s } : {}), ...(r ? { repeats: r } : {}), ...(arrangement !== undefined ? { arrangement } : {}), ...(instruments ? { instruments } : {}), ...midiMap(c, d),
  })));

  server.registerTool("list_templates", {
    title: "List project templates",
    description: `The templates new projects start from: the built-in Blank (an empty project with a new device project's defaults), then the user's templates in ${service.paths.templates ?? "the templates folder"}.`,
    inputSchema: {}, annotations: READ,
  }, () => run(() => svc.listTemplates()));

  server.registerTool("new_project", {
    title: "New project from template",
    description: `Makes a new project from a template (default Blank) as a new file in ${service.paths.copies}, opens it and returns its summary. Never overwrites a file and never writes to the card.`,
    inputSchema: {
      template: z.string().optional().describe("A name from list_templates; default Blank"),
      name: z.string().max(32).optional().describe("The project's name (up to 32 plain characters), also its file name"),
    },
    annotations: WRITE,
  }, ({ template, name }) => run(async () => svc.summary((await svc.newProject(template, name)).id)));

  server.registerTool("save_template", {
    title: "Save as template",
    description: `Saves an open project, with its edits, as a template in ${service.paths.templates ?? "the templates folder"}, for new_project. Never overwrites a template.`,
    inputSchema: { project, name: z.string().describe("The template's name: letters, digits, spaces or . ( ) + - _") }, annotations: WRITE,
  }, ({ project: id, name }) => run(() => svc.saveTemplate(id, name)));

  const LIVE = "Live clips go to the running Ableton Live set through the Producer Pal device (localhost:3350/mcp), laid out as export_als lays out the Session view: one Live track per Circuit track (found by name, created when missing), a row per scene and then a row per pattern, each clip looping; level, pan and send lanes become clip envelopes where Producer Pal can write them.";
  server.registerTool("live_status", {
    title: "Live link status",
    description: "Whether the Live link is on and for which project, and whether Live and Producer Pal answer (connected, live-not-running, producer-pal-not-found, error), with the last push.",
    inputSchema: {}, annotations: READ,
  }, () => run(() => svc.liveStatus()));

  server.registerTool("live_link", {
    title: "Turn the Live link on or off",
    description: `On: pushes every Session clip of the project into Live, then, after each edit, only the clips it changed. Off: stops following edits (clips already in Live stay). ${LIVE} When Live or Producer Pal is not running the status says so and nothing is changed.`,
    inputSchema: { project, on: z.boolean() },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  }, ({ project: id, on }) => run(() => svc.setLiveLink(id, on)));

  server.registerTool("push_to_live", {
    title: "Push to Live",
    description: `Pushes every Session clip of the project into Live once, replacing the notes of the clips in its rows. ${LIVE}`,
    inputSchema: { project },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  }, ({ project: id }) => run(() => svc.pushToLive(id)));

  // ---------------------------------------------------------------- SD card and pack writes
  const packDir = z.string().describe("A pack folder: <card>/Tracks/NN_Pack on a mounted card (from card_list), or a local pack copy");
  const slot = z.number().int().min(0).max(63).describe("Slot 0–63: the file's NN_ prefix");
  const confirm = z.literal(true).describe("Must be true: the user has seen the plan and approved this write");
  const token = z.string().min(1).describe("The token from the plan the user approved; the write is refused if the card changed since");

  server.registerTool("card_list", {
    title: "List cards",
    description: "The SD cards mounted now (removable volumes with a Tracks folder) and their packs, whether each pack may be written (and why not), and the local pack copies. With `pack`, that pack's project slots and samples and its sample memory.",
    inputSchema: { pack: packDir.optional() }, annotations: READ,
  }, ({ pack }) => run(() => (pack ? svc.cardSlots(pack) : svc.cards())));

  server.registerTool("card_write_plan", {
    title: "Plan a project write to a card",
    description: "Reads only. What writing a saved project file (e.g. from save_copy) into a project slot of a card pack would do: the file written (NN_Name.ncs), the files backed up and removed, warnings, and the token card_write needs. The source must open as a Circuit Tracks project.",
    inputSchema: { source: z.string().describe("A saved .ncs file, e.g. the path save_copy returned"), pack: packDir, slot }, annotations: READ,
  }, ({ source, pack, slot: n }) => run(() => svc.cardWritePlan(source, pack, n)));

  server.registerTool("card_write", {
    title: "Write a project to a card",
    description: "Writes the project as card_write_plan planned: backs up what it replaces (outside the card), writes through a temporary file, reads it back and compares, and removes any ._ or .DS_Store file it caused. Needs confirm: true and the plan's token; refused if the card changed since the plan.",
    inputSchema: { source: z.string(), pack: packDir, slot, confirm, token }, annotations: CARD_WRITE,
  }, ({ source, pack, slot: n, confirm: c, token: t }) => run(() => svc.cardWrite(source, pack, n, { confirm: c, token: t })));

  server.registerTool("sample_import_plan", {
    title: "Plan a sample import",
    description: "Reads only. What importing a WAV or AIFF file into a sample slot (PCM/NN_Name.wav) of a pack would do: the conversion to 48 kHz 16-bit mono, the pack's sample memory after it (the device's limit is about 196 s for all 64 samples), the file written, what is backed up and removed, and the token sample_import needs.",
    inputSchema: { pack: packDir, slot, audio: z.string().describe("Path to a .wav or .aif/.aiff file"), name: z.string().optional().describe("Sample name (up to 23 characters); default: the file's name") },
    annotations: READ,
  }, ({ pack, slot: n, audio, name }) => run(() => svc.sampleImportPlan(pack, n, audio, name ? { name } : {})));

  server.registerTool("sample_import", {
    title: "Import a sample",
    description: "Imports the sample as sample_import_plan planned, with the same backup, temporary-file write and read-back as card_write. Needs confirm: true and the plan's token.",
    inputSchema: { pack: packDir, slot, audio: z.string(), name: z.string().optional(), confirm, token }, annotations: CARD_WRITE,
  }, ({ pack, slot: n, audio, name, confirm: c, token: t }) => run(() => svc.sampleImport(pack, n, audio, { ...(name ? { name } : {}), confirm: c, token: t })));

  server.registerTool("card_backups", {
    title: "List card backups",
    description: `The backup sets in ${service.paths.cardBackups ?? "the card backups folder"}, newest first: which files each write replaced, wrote and removed.`,
    inputSchema: {}, annotations: READ,
  }, () => run(() => svc.cardBackups()));

  server.registerTool("card_restore_plan", {
    title: "Plan a restore from a backup",
    description: "Reads only. What restoring a backup set would do: put the files it holds back on the card (which must be mounted) and remove the files that write added (if unchanged since), with the token card_restore needs.",
    inputSchema: { backup: z.string().describe("A backup set id from card_backups") }, annotations: READ,
  }, ({ backup }) => run(() => svc.cardRestorePlan(backup)));

  server.registerTool("card_restore", {
    title: "Restore from a backup",
    description: "Restores a backup set as card_restore_plan planned. The files it replaces are backed up first, so a restore can be undone too. Needs confirm: true and the plan's token.",
    inputSchema: { backup: z.string(), confirm, token }, annotations: CARD_WRITE,
  }, ({ backup, confirm: c, token: t }) => run(() => svc.cardRestore(backup, { confirm: c, token: t })));

  server.registerTool("copy_pack_local", {
    title: "Copy a pack locally",
    description: `Copies a pack folder (from the card copy or a card) into ${service.paths.packs ?? "the local packs folder"}, so samples can be imported without a card. Never overwrites; nothing is written to the source.`,
    inputSchema: { pack: z.string().describe("A pack folder, NN_Name") }, annotations: WRITE,
  }, ({ pack }) => run(() => svc.copyPackLocal(pack)));

  return server;
}
