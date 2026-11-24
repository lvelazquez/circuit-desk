// Card write-back and sample import, on a fake volumes root in a temporary folder. Nothing here
// touches /Volumes: every service gets its own temporary `volumes`, and the probe is injected.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { blankProject } from "../../ncs/src/testing.ts";
import { convertSample, decodeAudio, encodePcm16Mono, PACK_SAMPLE_WORDS, resample } from "./audio.ts";
import type { VolumeProbe } from "./card.ts";
import { ProjectService } from "./service.ts";

const removable: VolumeProbe = () => ({ removable: true, fsType: "msdos", note: "test: removable" });

function setup(opts: { probe?: VolumeProbe; afterCardWrite?: (p: string) => void } = {}) {
  const root = mkdtempSync(join(tmpdir(), "cd-card-"));
  const volumes = join(root, "Volumes");
  const card = join(volumes, "CIRCUIT");
  const pack = join(card, "Tracks", "03_My Pack");
  mkdirSync(join(pack, "Sessions"), { recursive: true });
  mkdirSync(join(pack, "PCM"));
  mkdirSync(join(card, "Tracks", "00_First", "Sessions"), { recursive: true });
  mkdirSync(join(volumes, "Not a card")); // no Tracks folder
  symlinkSync("/", join(volumes, "Macintosh HD")); // the boot volume, as macOS mounts it
  const paths = { library: join(root, "lib"), copies: join(root, "copies"), exports: join(root, "exports"), socket: join(root, "s"), volumes, cardBackups: join(root, "Card backups"), packs: join(root, "Packs") };
  mkdirSync(paths.copies);
  const svc = new ProjectService(paths, { volumeProbe: opts.probe ?? removable, ...(opts.afterCardWrite ? { afterCardWrite: opts.afterCardWrite } : {}) });
  const source = join(paths.copies, "Song 2026.ncs");
  writeFileSync(source, blankProject("New Song"));
  return { root, volumes, card, pack, paths, svc, source };
}

const files = (d: string): string[] => readdirSync(d).sort();

describe("card: listing", () => {
  it("lists cards with a Tracks folder, never the boot volume, and says which packs may be written", () => {
    const { svc, pack } = setup();
    const r = svc.cards();
    expect(r.cards.map((c) => c.name)).toEqual(["CIRCUIT"]);
    const packs = r.cards[0]!.packs;
    expect(packs.map((p) => [p.folder, p.writable])).toEqual([["00_First", false], ["03_My Pack", true]]);
    expect(packs[0]!.why).toMatch(/pack 00/);
    writeFileSync(join(pack, "Sessions", "05_Old.ncs"), blankProject("Old"));
    expect(svc.cardSlots(pack).sessions).toEqual([{ slot: 5, file: "05_Old.ncs", name: "Old", size: blankProject().length }]);
  });

  it("refuses a volume that is not removable", () => {
    const { svc, source, pack } = setup({ probe: () => ({ removable: false, fsType: "apfs", note: "internal disk" }) });
    expect(svc.cards().cards[0]!.packs.every((p) => !p.writable)).toBe(true);
    expect(() => svc.cardWritePlan(source, pack, 1)).toThrow(/not removable media/);
  });
});

describe("card: writing a project", () => {
  it("plans first, then writes only with confirm and the plan's token, and verifies the bytes", () => {
    const { svc, source, pack, paths } = setup();
    const plan = svc.cardWritePlan(source, pack, 7);
    expect(plan.file).toBe("07_New Song.ncs");
    expect(plan.writes).toEqual([expect.objectContaining({ path: expect.stringMatching(/Sessions\/07_New Song\.ncs$/), replaces: false })]);
    expect(plan.backups).toEqual([]);
    expect(files(join(pack, "Sessions"))).toEqual([]); // the plan wrote nothing
    expect(() => svc.cardWrite(source, pack, 7, { confirm: false as unknown as true, token: plan.token })).toThrow(/confirm: true/);
    expect(() => svc.cardWrite(source, pack, 7, { confirm: true, token: "nope" })).toThrow(/changed since the plan/);
    expect(files(join(pack, "Sessions"))).toEqual([]);
    const done = svc.cardWrite(source, pack, 7, { confirm: true, token: plan.token });
    expect(done.written).toEqual([expect.objectContaining({ verified: true })]);
    expect(readFileSync(join(pack, "Sessions", "07_New Song.ncs")).equals(readFileSync(source))).toBe(true);
    // No temporary file and nothing else left in the pack.
    expect(files(join(pack, "Sessions"))).toEqual(["07_New Song.ncs"]);
    expect(done.backup.startsWith(paths.cardBackups)).toBe(true);
    const manifest = JSON.parse(readFileSync(join(done.backup, "manifest.json"), "utf8"));
    expect(manifest).toMatchObject({ action: "write-project", complete: true, entries: [], written: [{ rel: "Tracks/03_My Pack/Sessions/07_New Song.ncs" }] });
  });

  it("backs up what it replaces, removes other files of the slot, and restores them", () => {
    const { svc, source, pack } = setup();
    const old = blankProject("Old Song"); old[100] = 42;
    writeFileSync(join(pack, "Sessions", "05_Old Song.ncs"), old);
    writeFileSync(join(pack, "Sessions", "06_Keep.ncs"), blankProject("Keep"));
    const plan = svc.cardWritePlan(source, pack, 5);
    expect(plan.backups.map((b) => b.path.split("/").pop())).toEqual(["05_Old Song.ncs"]);
    expect(plan.removes).toEqual([expect.stringMatching(/05_Old Song\.ncs$/)]);
    const done = svc.cardWrite(source, pack, 5, { confirm: true, token: plan.token });
    expect(files(join(pack, "Sessions"))).toEqual(["05_New Song.ncs", "06_Keep.ncs"]);
    // The backup is outside the card, a byte-exact copy, in a folder shaped like the pack (no "Tracks").
    const backup = join(done.backup, "03_My Pack", "Sessions", "05_Old Song.ncs");
    expect(readFileSync(backup).equals(Buffer.from(old))).toBe(true);
    expect(svc.cardBackups()[0]).toMatchObject({ action: "write-project", files: ["Tracks/03_My Pack/Sessions/05_Old Song.ncs"] });

    const id = svc.cardBackups()[0]!.id;
    const rp = svc.cardRestorePlan(id);
    expect(rp.writes.map((w) => w.path)).toEqual([expect.stringMatching(/05_Old Song\.ncs$/)]);
    expect(rp.removes).toEqual([expect.stringMatching(/05_New Song\.ncs$/)]);
    expect(() => svc.cardRestore(id, { confirm: undefined as unknown as true, token: rp.token })).toThrow(/confirm/);
    const restored = svc.cardRestore(id, { confirm: true, token: rp.token });
    expect(files(join(pack, "Sessions"))).toEqual(["05_Old Song.ncs", "06_Keep.ncs"]);
    expect(readFileSync(join(pack, "Sessions", "05_Old Song.ncs")).equals(Buffer.from(old))).toBe(true);
    // The restore kept its own backup of what it removed, so it can be undone too.
    expect(existsSync(join(restored.backup, "03_My Pack", "Sessions", "05_New Song.ncs"))).toBe(true);
  });

  it("refuses when the card changed between the plan and the write", () => {
    const { svc, source, pack } = setup();
    writeFileSync(join(pack, "Sessions", "02_A.ncs"), blankProject("A"));
    const plan = svc.cardWritePlan(source, pack, 2);
    writeFileSync(join(pack, "Sessions", "02_A.ncs"), blankProject("A, edited on the device"));
    expect(() => svc.cardWrite(source, pack, 2, { confirm: true, token: plan.token })).toThrow(/changed since the plan/);
    expect(files(join(pack, "Sessions"))).toEqual(["02_A.ncs"]);
  });

  it("removes AppleDouble and .DS_Store files that appear during the write, and keeps ones already there", () => {
    const { svc, source, pack } = setup({ afterCardWrite: (p) => { writeFileSync(join(p, "..", `._${p.split("/").pop()!}`), "x"); writeFileSync(join(p, "..", "..", ".DS_Store"), "x"); } });
    writeFileSync(join(pack, "Sessions", "._09_Before.ncs"), "user's");
    const plan = svc.cardWritePlan(source, pack, 1);
    expect(plan.junkBefore).toEqual([expect.stringMatching(/\._09_Before\.ncs$/)]);
    const done = svc.cardWrite(source, pack, 1, { confirm: true, token: plan.token });
    expect(done.cleaned.map((p) => p.split("/").pop())).toEqual(expect.arrayContaining(["._01_New Song.ncs", ".DS_Store"]));
    expect(files(join(pack, "Sessions"))).toEqual(["._09_Before.ncs", "01_New Song.ncs"]);
    expect(files(pack)).toEqual(["PCM", "Sessions"]);
  });

  it("refuses anything that is not a pack on a card, and files that are not projects", () => {
    const { svc, source, card, volumes, root, paths } = setup();
    const elsewhere = join(root, "elsewhere", "Tracks", "03_X");
    mkdirSync(join(elsewhere, "Sessions"), { recursive: true });
    expect(() => svc.cardWritePlan(source, elsewhere, 1)).toThrow(/only on a card/);
    mkdirSync(join(card, "Other", "03_X", "Sessions"), { recursive: true });
    expect(() => svc.cardWritePlan(source, join(card, "Other", "03_X"), 1)).toThrow(/Tracks\/NN_Pack/);
    symlinkSync(elsewhere, join(card, "Tracks", "04_Link"));
    expect(() => svc.cardWritePlan(source, join(card, "Tracks", "04_Link"), 1)).toThrow(/refusing/);
    expect(() => svc.cardWritePlan(source, join(card, "Tracks", "00_First"), 1)).toThrow(/pack 00/);
    expect(() => svc.cardWritePlan(source, join(volumes, "Macintosh HD", "Tracks", "03_X"), 1)).toThrow();
    expect(() => svc.cardWritePlan(source, join(card, "Tracks", "03_My Pack"), 64)).toThrow(/0–63/);
    const junk = join(paths.copies, "junk.ncs");
    writeFileSync(junk, new Uint8Array(100));
    expect(() => svc.cardWritePlan(junk, join(card, "Tracks", "03_My Pack"), 1)).toThrow(/not a Circuit Tracks project/);
    expect(files(join(card, "Tracks", "03_My Pack", "Sessions"))).toEqual([]);
  });

  it("warns about a stray file that would take the slot, and removes it after backing it up", () => {
    const { svc, source, pack } = setup();
    writeFileSync(join(pack, "Sessions", "04_notes.bak"), "x");
    const plan = svc.cardWritePlan(source, pack, 4);
    expect(plan.warnings.join(" ")).toMatch(/04_notes\.bak.*may take it for this slot/);
    svc.cardWrite(source, pack, 4, { confirm: true, token: plan.token });
    expect(files(join(pack, "Sessions"))).toEqual(["04_New Song.ncs"]);
  });

  it("is off when no volumes root is set up", () => {
    const root = mkdtempSync(join(tmpdir(), "cd-nocard-"));
    const svc = new ProjectService({ library: root, copies: root, exports: root, socket: join(root, "s") });
    expect(() => svc.cards()).toThrow(/not set up/);
  });
});

// ---------------------------------------------------------------- audio
function wav(channels: Float32Array[], rate: number, bits: 16 | 24 | 32, float = false): Uint8Array {
  const n = channels[0]!.length, nch = channels.length, w = bits / 8, data = n * nch * w;
  const b = new Uint8Array(44 + data), v = new DataView(b.buffer);
  b.set([82, 73, 70, 70]); v.setUint32(4, 36 + data, true); b.set([87, 65, 86, 69, 102, 109, 116, 32], 8);
  v.setUint32(16, 16, true); v.setUint16(20, float ? 3 : 1, true); v.setUint16(22, nch, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * nch * w, true); v.setUint16(32, nch * w, true); v.setUint16(34, bits, true);
  b.set([100, 97, 116, 97], 36); v.setUint32(40, data, true);
  for (let i = 0; i < n; i++) for (let c = 0; c < nch; c++) {
    const o = 44 + (i * nch + c) * w, x = channels[c]![i]!;
    if (float) v.setFloat32(o, x, true);
    else if (bits === 16) v.setInt16(o, Math.round(x * 32767), true);
    else if (bits === 24) { const s = Math.round(x * 8388607); b[o] = s & 255; b[o + 1] = (s >> 8) & 255; b[o + 2] = (s >> 16) & 255; }
    else v.setInt32(o, Math.round(x * 2147483647), true);
  }
  return b;
}

function aiff(channels: Float32Array[], rate: number): Uint8Array {
  const n = channels[0]!.length, nch = channels.length, data = n * nch * 2;
  const b = new Uint8Array(12 + 26 + 16 + data), v = new DataView(b.buffer);
  b.set([70, 79, 82, 77]); v.setUint32(4, b.length - 8); b.set([65, 73, 70, 70, 67, 79, 77, 77], 8);
  v.setUint32(16, 18); v.setInt16(20, nch); v.setUint32(22, n); v.setInt16(26, 16);
  // 80-bit extended sample rate.
  const exp = Math.floor(Math.log2(rate)); v.setUint16(28, exp + 16383); v.setUint32(30, Math.floor(rate / 2 ** (exp - 31)) >>> 0); v.setUint32(34, 0);
  b.set([83, 83, 78, 68], 38); v.setUint32(42, 8 + data); v.setUint32(46, 0); v.setUint32(50, 0);
  for (let i = 0; i < n; i++) for (let c = 0; c < nch; c++) v.setInt16(54 + (i * nch + c) * 2, Math.round(channels[c]![i]! * 32767));
  return b;
}

const sine = (n: number, rate: number, hz: number, amp = 0.5): Float32Array => Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate));

describe("sample conversion", () => {
  it("keeps a 48 kHz 16-bit mono file's samples exactly, with the card's 44-byte header", () => {
    const pcm = Int16Array.from({ length: 1000 }, (_, i) => ((i * 37) % 2000) - 1000);
    const src = encodePcm16Mono(pcm);
    const out = convertSample(src);
    expect(Buffer.from(out.wav).equals(Buffer.from(src))).toBe(true);
    expect(out.steps[0]).toMatch(/copied as they are/);
  });

  it("mixes down, resamples to 48 kHz and converts 24-bit, float and AIFF input", () => {
    const l = sine(44_100, 44_100, 1000), r = sine(44_100, 44_100, 1000);
    const out = convertSample(wav([l, r], 44_100, 24));
    expect(out.frames).toBe(48_000);
    expect(out.input).toMatchObject({ container: "wav", sampleRate: 44_100, channels: 2, encoding: "PCM 24-bit" });
    expect(out.steps.join(" | ")).toMatch(/mixed 2 channels.*resampled 44100 Hz → 48000 Hz.*PCM 24-bit → PCM 16-bit/);
    const v = new DataView(out.wav.buffer);
    expect([v.getUint16(20, true), v.getUint16(22, true), v.getUint32(24, true), v.getUint16(34, true), v.getUint32(40, true)]).toEqual([1, 1, 48_000, 16, 96_000]);
    // The resampled sine matches the ideal 1 kHz sine at 48 kHz (away from the edges) to −60 dB.
    const back = decodeAudio(out.wav).channels[0]!, ideal = sine(48_000, 48_000, 1000);
    let err = 0; for (let i = 1000; i < 47_000; i++) err = Math.max(err, Math.abs(back[i]! - ideal[i]!));
    expect(err).toBeLessThan(0.001);
    expect(convertSample(wav([sine(4800, 96_000, 440)], 96_000, 32, true)).frames).toBe(2400);
    const a = convertSample(aiff([sine(480, 48_000, 440), sine(480, 48_000, 440)], 48_000));
    expect(a.input).toMatchObject({ container: "aiff", sampleRate: 48_000, channels: 2 });
    expect(a.frames).toBe(480);
  });

  it("does not alias when downsampling: a tone above the new Nyquist is filtered out", () => {
    const out = resample(sine(96_000, 96_000, 30_000), 96_000, 48_000);
    let peak = 0; for (let i = 500; i < out.length - 500; i++) peak = Math.max(peak, Math.abs(out[i]!));
    expect(peak).toBeLessThan(0.01);
  });

  it("refuses what is not audio, and compressed files", () => {
    expect(() => convertSample(new TextEncoder().encode("hello, this is not audio"))).toThrow(/not a WAV or AIFF/);
    const adpcm = wav([sine(10, 48_000, 1)], 48_000, 16); new DataView(adpcm.buffer).setUint16(20, 2, true);
    expect(() => convertSample(adpcm)).toThrow(/unsupported WAV encoding/);
  });
});

describe("sample import", () => {
  it("imports into a card pack's PCM slot with a plan, a backup and a read-back", () => {
    const { svc, pack, root } = setup();
    writeFileSync(join(pack, "PCM", "12_Old Clap.wav"), encodePcm16Mono(new Int16Array(10)));
    const audio = join(root, "My Clap!.aif");
    writeFileSync(audio, aiff([sine(4410, 44_100, 300)], 44_100));
    const plan = svc.sampleImportPlan(pack, 12, audio);
    expect(plan.file).toBe("12_My Clap!.wav");
    expect(plan.conversion.format).toMatch(/16-bit, mono, 48 000 Hz/);
    expect(plan.removes).toEqual([expect.stringMatching(/12_Old Clap\.wav$/)]);
    expect(plan.sampleMemory.secondsLimit).toBeCloseTo(196.6, 1);
    const done = svc.sampleImport(pack, 12, audio, { confirm: true, token: plan.token });
    expect(files(join(pack, "PCM"))).toEqual(["12_My Clap!.wav"]);
    expect(decodeAudio(readFileSync(join(pack, "PCM", "12_My Clap!.wav"))).sampleRate).toBe(48_000);
    expect(existsSync(join(done.backup, "03_My Pack", "PCM", "12_Old Clap.wav"))).toBe(true);
  });

  it("refuses a sample that would overflow the pack's sample memory", () => {
    const { svc, pack, root } = setup();
    // One existing sample using all but about a second of the memory.
    writeFileSync(join(pack, "PCM", "00_Huge.wav"), encodePcm16Mono(new Int16Array(PACK_SAMPLE_WORDS - 0x100 - 48_000)));
    const audio = join(root, "two seconds.wav");
    writeFileSync(audio, wav([sine(96_000, 48_000, 100)], 48_000, 16));
    expect(() => svc.sampleImportPlan(pack, 1, audio)).toThrow(/sample memory would overflow/);
    expect(svc.sampleImportPlan(pack, 0, audio).sampleMemory.wordsAfter).toBeLessThan(PACK_SAMPLE_WORDS); // replacing the huge one fits
  });

  it("imports into a local copy of a read-only pack, never into the card copy itself", () => {
    const { svc, paths, root } = setup();
    const library = join(paths.library, "Tracks", "05_Copied");
    mkdirSync(join(library, "Sessions"), { recursive: true }); mkdirSync(join(library, "PCM"));
    writeFileSync(join(library, "Sessions", "00_Song.ncs"), blankProject("Song"));
    writeFileSync(join(library, "PCM", "._00_Kick.wav"), "x");
    const audio = join(root, "kick.wav");
    writeFileSync(audio, wav([sine(480, 48_000, 60)], 48_000, 16));
    expect(() => svc.sampleImportPlan(library, 3, audio)).toThrow(/only on a card/);
    expect(svc.packPlace(library)).toMatchObject({ kind: null, why: expect.stringMatching(/only on a card/) });
    const { id } = svc.openProject(join(library, "Sessions", "00_Song.ncs"));
    const local = svc.copyPackLocal(library, id);
    expect(local.path).toBe(join(paths.packs, "05_Copied"));
    expect(local.project).toBe(join(paths.packs, "05_Copied", "Sessions", "00_Song.ncs"));
    expect(files(join(local.path, "PCM"))).toEqual([]); // dot files are not copied
    expect(() => svc.copyPackLocal(library)).toThrow(/already exists/);
    expect(svc.packPlace(local.path)).toEqual({ kind: "local", label: "local", why: null });
    const plan = svc.sampleImportPlan(local.path, 3, audio, { name: "Kick" });
    expect(plan.place.kind).toBe("local");
    svc.sampleImport(local.path, 3, audio, { name: "Kick", confirm: true, token: plan.token });
    expect(files(join(local.path, "PCM"))).toEqual(["03_Kick.wav"]);
    expect(files(join(library, "PCM"))).toEqual(["._00_Kick.wav"]);
  });
});
