// The Live push against a fake Producer Pal (an in-process MCP server that records tool calls).
// Nothing here talks to a real Live: every connection goes to 127.0.0.1 on a test port.
import { afterEach, describe, expect, it } from "vitest";
import * as N from "@circuit-desk/ncs";
import { arrange, LIVE_KIT_KEYS, LIVE_PLAY_CHANNELS, type Arrangement } from "@circuit-desk/export";
import { blankProject } from "../../ncs/src/testing.ts";
import { clipLength, envelopeText, noteValue, notesText, pitchName, position } from "./notation.ts";
import { livePlan } from "./plan.ts";
import { parseResult } from "./producer-pal.ts";
import { LiveLink } from "./link.ts";
import { closedPort, fakeProducerPal, type FakeProducerPal } from "./testing.ts";

function putNote(b: Uint8Array, t: number, i: number, s: number, u: number, note: number, gate: number, vel: number): void {
  const o = N.notePatternOffset(t, i) + s * N.STEP;
  b[o] = (b[o] ?? 0) | (1 << u);
  const q = o + 4 + 4 * u;
  b[q] = note; b[q + 1] = gate; b[q + 2] = 0; b[q + 3] = vel;
}
const putHit = (b: Uint8Array, d: number, i: number, s: number, vel: number): void => { b[N.drumPatternOffset(d, i) + s] = vel; };

/** Synth 1 pattern 1: C3 on step 1; Drum 1 pattern 2: a hit on step 5. */
function project(): Uint8Array {
  const b = blankProject("Push");
  putNote(b, 0, 0, 0, 0, 60, 6, 100);
  putHit(b, 0, 1, 4, 90);
  return b;
}
const live = (b: Uint8Array): Arrangement => arrange(N.openProject(b), { channels: LIVE_PLAY_CHANNELS, drumNotes: LIVE_KIT_KEYS, automationCcs: false });

describe("bar|beat notation", () => {
  it("writes pitches, positions, note values and lengths as Producer Pal reads them", () => {
    expect([pitchName(60), pitchName(36), pitchName(61), pitchName(0)]).toEqual(["C3", "C1", "C#3", "C-2"]);
    expect([position(0, 480), position(720, 480), position(1920, 480), position(40, 480)]).toEqual(["1|1", "1|2.5", "2|1", "1|1.083333"]);
    expect([noteValue(120, 480), noteValue(360, 480), noteValue(1920, 480), noteValue(20, 480)]).toEqual(["n/16", "n3/16", "n/1", "n/96"]);
    expect([clipLength(1920, 480), clipLength(3840, 480), clipLength(2400, 480), clipLength(960, 480)]).toEqual(["1bar", "2bar", "1bar+n/4", "n/2"]);
    expect(notesText([{ tick: 480, dur: 120, pitch: 62, velocity: 80 }, { tick: 0, dur: 240, pitch: 60, velocity: 100 }], 480)).toBe("v100 n/8 C3 1|1\nv80 n/16 D3 1|2");
    expect(envelopeText([{ tick: 120, value: 0.5 }, { tick: 0, value: 0.85 }], 480)).toBe("1|1 0.85 _ 1|1.25 0.5");
  });

  it("parses Producer Pal's compact results as well as JSON", () => {
    expect(parseResult('{"a":1}')).toEqual({ a: 1 });
    expect(parseResult('{tempo:120,tracks:[{id:"1",name:"Synth 1"},{name:"a:b,c:\\"d"}],"odd key":true}')).toEqual({ tempo: 120, tracks: [{ id: "1", name: "Synth 1" }, { name: 'a:b,c:"d' }], "odd key": true });
    expect(parseResult("not a result")).toBeUndefined();
  });
});

describe("Session layout", () => {
  it("has the exported set's rows: scenes played, then patterns 1–8, with mixer lanes as envelopes", () => {
    let p = N.openProject(project());
    const level = new Array<number | null>(N.LANE).fill(null);
    level[0] = 127; level[4 * 6] = 0; // Synth 1 level (lane 9): full, then silent from step 5
    p = N.writeLane(p, 0, 0, 8, level);
    const macro = new Array<number | null>(N.LANE).fill(null);
    macro[0] = 10;
    p = N.writeLane(p, 0, 0, 0, macro);
    const plan = livePlan(live(p.bytes));
    expect(plan.rows).toEqual(["Current chains", ...Array.from({ length: 8 }, (_, k) => `Pattern ${k + 1}`)]);
    expect(plan.clips).toHaveLength(8 * 9);
    const p1 = plan.clips.find((c) => c.track === "Synth 1" && c.row === 1)!;
    expect(p1).toMatchObject({ name: "Synth 1 · 1", length: 1920, notes: [{ tick: 0, dur: 120, pitch: 60, velocity: 100 }] });
    expect(p1.envelopes).toEqual({ volume: [{ tick: 0, value: 0.85 }, { tick: 480, value: 0 }] });
    const d2 = plan.clips.find((c) => c.track === "Drum 1" && c.row === 2)!;
    expect(d2.notes).toEqual([expect.objectContaining({ tick: 480, pitch: LIVE_KIT_KEYS[0] })]);
    expect(plan.notes.join(" ")).toMatch(/synth macros/);
  });
});

describe("Live link (fake Producer Pal)", () => {
  let fake: FakeProducerPal | null = null;
  afterEach(async () => { await fake?.close(); fake = null; });

  it("pushes the project's clips, then only the clips an edit changes", async () => {
    fake = await fakeProducerPal({ tracks: ["Audio", "Synth 1"] });
    const link = new LiveLink({ url: fake.url, debounceMs: 20 });
    let bytes = project();
    const s = await link.start("p1", () => live(bytes));
    expect(s).toMatchObject({ state: "connected", project: "p1" });
    expect(fake.calls[0]).toEqual({ tool: "ppal-connect", args: {} });
    // Synth 1 is found by name (track 1); Drum 1 is created; empty tracks are not.
    expect(fake.tracks.map((t) => t.name)).toEqual(["Audio", "Synth 1", "Drum 1"]);
    expect(fake.calls.find((c) => c.tool === "ppal-update-live-set")?.args).toEqual({ tempo: 120 });
    expect([...fake.clips.keys()].sort()).toEqual(["t1/s0", "t1/s1", "t2/s2"]);
    expect(fake.clips.get("t1/s1")).toMatchObject({ name: "Synth 1 · 1", color: "#B28CFF", length: "1bar", looping: true, notes: "v100 n/16 C3 1|1" });
    expect(fake.clips.get("t2/s2")).toMatchObject({ name: "Drum 1 · 2", notes: "v90 n/64 C1 1|2" });
    expect(fake.scenes.slice(0, 3)).toEqual(["Current chains", "Pattern 1", "Pattern 2"]);
    expect(fake.scenes).toHaveLength(9);

    // An edit to Synth 1 pattern 1: its pattern clip and the "Current chains" clip that plays it.
    fake.calls.length = 0;
    bytes = bytes.slice();
    putNote(bytes, 0, 0, 2, 0, 64, 6, 90);
    link.changed("p1", () => live(bytes));
    link.changed("p2", () => { throw new Error("another project is not followed"); });
    await link.flush();
    expect(fake.calls.map((c) => [c.tool, c.args["path"]])).toEqual([["ppal-update-clip", "t1/s0"], ["ppal-update-clip", "t1/s1"]]);
    expect(fake.calls[1]!.args).toMatchObject({ preTransforms: "delete", start: "1|1", length: "1bar" });
    expect(fake.clips.get("t1/s1")!.notes).toBe("v100 n/16 C3 1|1\nv90 n/16 E3 1|1.5");
    expect(link.status().lastPush).toMatchObject({ clips: 2 });

    // Emptying Drum 1 pattern 2 clears its slot.
    fake.calls.length = 0;
    bytes = bytes.slice();
    putHit(bytes, 0, 1, 4, 0);
    link.changed("p1", () => live(bytes));
    await link.flush();
    expect(fake.calls.map((c) => [c.tool, c.args["path"]])).toEqual([["ppal-delete", "t2/s2"]]);
    expect(fake.clips.has("t2/s2")).toBe(false);

    // Off: edits are not pushed.
    await link.stop();
    fake.calls.length = 0;
    link.changed("p1", () => live(bytes));
    await link.flush();
    expect(fake.calls).toEqual([]);
    expect(link.status().state).toBe("off");
  });

  it("debounces edits and pushes within a second", async () => {
    fake = await fakeProducerPal({ tracks: ["Synth 1"] });
    const link = new LiveLink({ url: fake.url, debounceMs: 100 });
    let bytes = project();
    await link.start("p1", () => live(bytes));
    fake.calls.length = 0;
    const t0 = Date.now();
    for (let k = 1; k <= 4; k++) {
      bytes = bytes.slice();
      putNote(bytes, 0, 0, k, 0, 60 + k, 6, 100);
      link.changed("p1", () => live(bytes));
    }
    while (fake.clips.get("t0/s1")?.notes.split("\n").length !== 5 && Date.now() - t0 < 1000) await new Promise((r) => setTimeout(r, 10));
    expect(Date.now() - t0).toBeLessThan(1000);
    // Four edits, one push: two clips, each written once.
    expect(fake.calls.filter((c) => c.tool === "ppal-update-clip")).toHaveLength(2);
    await link.stop();
  });

  it("writes mixer automation as clip envelopes, and stops trying when Producer Pal cannot", async () => {
    const withLevel = (): Uint8Array => {
      const level = new Array<number | null>(N.LANE).fill(null);
      level[0] = 127;
      return N.writeLane(N.openProject(project()), 0, 0, 8, level).bytes;
    };
    fake = await fakeProducerPal({ tracks: ["Synth 1"] });
    let link = new LiveLink({ url: fake.url });
    await link.start("p1", () => live(withLevel()));
    expect(fake.clips.get("t0/s1")!.envelopes).toBe("volume: 1|1 0.85");
    await link.stop();
    await fake.close();

    fake = await fakeProducerPal({ tracks: ["Synth 1"], envelopes: false });
    link = new LiveLink({ url: fake.url });
    const s = await link.start("p1", () => live(withLevel()));
    expect(s.state).toBe("connected");
    expect(s.notes.join(" ")).toMatch(/envelopes not written/);
    expect(fake.calls.filter((c) => c.args["envelopes"] !== undefined)).toHaveLength(1);
    expect(fake.clips.get("t0/s1")!.notes).toBe("v100 n/16 C3 1|1");
    await link.stop();
  });

  it("fails fast and harmlessly when nothing listens", async () => {
    const url = `http://127.0.0.1:${await closedPort()}/mcp`;
    const t0 = Date.now();
    const off = await new LiveLink({ url, isLiveRunning: async () => false }).start("p1", () => live(project()));
    expect(off).toMatchObject({ state: "live-not-running", message: expect.stringMatching(/Live is not running/) });
    const noPal = await new LiveLink({ url, isLiveRunning: async () => true }).start("p1", () => live(project()));
    expect(noPal).toMatchObject({ state: "producer-pal-not-found", message: expect.stringMatching(/Producer Pal/) });
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("tells another MCP server, and a Producer Pal that cannot reach Live, from a working one", async () => {
    fake = await fakeProducerPal({ without: ["ppal-create-clip"] });
    expect((await new LiveLink({ url: fake.url }).start("p1", () => live(project()))).state).toBe("producer-pal-not-found");
    await fake.close();
    fake = await fakeProducerPal({ connectError: "Live API is disabled" });
    const s = await new LiveLink({ url: fake.url }).start("p1", () => live(project()));
    expect(s).toMatchObject({ state: "error", message: expect.stringMatching(/Live API is disabled/) });
  });

  it("reports a lost connection and reconnects on the next edit", async () => {
    fake = await fakeProducerPal({ tracks: ["Synth 1"] });
    const { url } = fake;
    const link = new LiveLink({ url, debounceMs: 10, connectTimeoutMs: 300, callTimeoutMs: 500, isLiveRunning: async () => false });
    let bytes = project();
    await link.start("p1", () => live(bytes));
    await fake.close();
    fake = null;
    bytes = bytes.slice();
    putNote(bytes, 0, 0, 1, 0, 62, 6, 100);
    link.changed("p1", () => live(bytes));
    await link.flush();
    expect(["error", "live-not-running"]).toContain(link.status().state);
    // Still following the project: the next edit tries again, and fails as fast.
    link.changed("p1", () => live(bytes));
    await link.flush();
    expect(link.status()).toMatchObject({ state: "live-not-running", project: "p1" });
    await link.stop();
  });
});
