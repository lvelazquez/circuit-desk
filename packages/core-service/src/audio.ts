// Sample import: reads a WAV or AIFF file and converts it to what a pack's PCM folder holds.
//
// The format is taken from evidence, not from Novation documentation (there is none):
// - every one of the 576 samples in the 9 packs of the card copy (2026-11-19) is PCM, 16-bit, mono,
//   48 000 Hz, with only a 16-byte `fmt ` chunk and a `data` chunk, so the data starts at byte 44
//   (surveyed for this feature; the upstream SD app saw the same on 832 samples, NOTAS:990);
// - the DSP reads samples directly as 16-bit at 48 kHz (NOTAS:4134-4138, docs/synth-engine-plan.md:149);
// - there is no known per-sample length limit. The pack's 64 samples share one sample memory: the
//   stock loader gives each (data bytes & ~511) / 2 + 0x100 words and stops at 0x900000 words
//   (≈ 196 s at 48 kHz) with "Sample Memory Exceeded" (NOTAS:2881, :3273, :987; sd_app.html:154, :643).
// Not confirmed on a device: that a converted file plays (P5 device check), and how the device treats
// a sample at the exact memory limit.

export const SAMPLE_RATE = 48_000;
/** The pack sample memory in 16-bit words, as the stock loader counts it (NOTAS:3273). */
export const PACK_SAMPLE_WORDS = 0x900000;
/** Words the stock loader gives a sample of `dataBytes` bytes of PCM data (NOTAS:2881). */
export const sampleWords = (dataBytes: number): number => Math.floor(dataBytes / 512) * 256 + 0x100;

export interface DecodedAudio {
  container: "wav" | "aiff";
  /** e.g. "PCM 24-bit", "float 32-bit". */
  encoding: string;
  sampleRate: number;
  channels: Float32Array[];
}

export class AudioFormatError extends Error {
  constructor(message: string) { super(message); this.name = "AudioFormatError"; }
}

const ascii = (b: Uint8Array, at: number, n: number): string => String.fromCharCode(...b.subarray(at, at + n));

/** Reads interleaved samples of `bits` bits into channels of floats in −1…1. */
function deinterleave(b: Uint8Array, at: number, bytes: number, nch: number, bits: number, float: boolean, little: boolean): Float32Array[] {
  const width = bits / 8, frame = width * nch;
  const frames = Math.floor(Math.min(bytes, b.length - at) / frame);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out = Array.from({ length: nch }, () => new Float32Array(frames));
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < nch; c++) {
      const o = at + f * frame + c * width;
      let x: number;
      if (float) x = bits === 32 ? v.getFloat32(o, little) : v.getFloat64(o, little);
      else if (bits === 8) x = little ? (v.getUint8(o) - 128) / 128 : v.getInt8(o) / 128; // WAV 8-bit is unsigned, AIFF signed
      else if (bits === 16) x = v.getInt16(o, little) / 32768;
      else if (bits === 24) {
        const [b0, b1, b2] = little ? [b[o]!, b[o + 1]!, b[o + 2]!] : [b[o + 2]!, b[o + 1]!, b[o]!];
        x = (((b2 << 24) | (b1 << 16) | (b0 << 8)) >> 8) / 8388608;
      } else x = v.getInt32(o, little) / 2147483648;
      out[c]![f] = x;
    }
  }
  return out;
}

function decodeWav(b: Uint8Array): DecodedAudio {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let fmt: { tag: number; nch: number; rate: number; bits: number } | null = null;
  for (let o = 12; o + 8 <= b.length;) {
    const id = ascii(b, o, 4), n = v.getUint32(o + 4, true);
    if (id === "fmt ") {
      let tag = v.getUint16(o + 8, true);
      if (tag === 0xfffe && n >= 40) tag = v.getUint16(o + 32, true); // WAVE_FORMAT_EXTENSIBLE: the sub-format's first two bytes
      fmt = { tag, nch: v.getUint16(o + 10, true), rate: v.getUint32(o + 12, true), bits: v.getUint16(o + 22, true) };
    } else if (id === "data") {
      if (!fmt) throw new AudioFormatError("the WAV file has no fmt chunk before its data");
      const float = fmt.tag === 3;
      if (!(fmt.tag === 1 && [8, 16, 24, 32].includes(fmt.bits)) && !(float && [32, 64].includes(fmt.bits))) {
        throw new AudioFormatError(`unsupported WAV encoding (format ${fmt.tag}, ${fmt.bits}-bit): use PCM 8/16/24/32-bit or float 32/64-bit`);
      }
      if (fmt.nch < 1 || fmt.rate < 1000) throw new AudioFormatError(`not a usable WAV file (${fmt.nch} channels at ${fmt.rate} Hz)`);
      return { container: "wav", encoding: `${float ? "float" : "PCM"} ${fmt.bits}-bit`, sampleRate: fmt.rate, channels: deinterleave(b, o + 8, n, fmt.nch, fmt.bits, float, true) };
    }
    o += 8 + n + (n & 1);
  }
  throw new AudioFormatError("the WAV file has no audio data");
}

/** The 80-bit IEEE extended float AIFF uses for its sample rate. */
function extended(b: Uint8Array, at: number): number {
  const exp = (((b[at]! & 0x7f) << 8) | b[at + 1]!) - 16383;
  let mant = 0;
  for (let i = 0; i < 8; i++) mant = mant * 256 + b[at + 2 + i]!;
  return (b[at]! & 0x80 ? -1 : 1) * mant * 2 ** (exp - 63);
}

function decodeAiff(b: Uint8Array, aifc: boolean): DecodedAudio {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let comm: { nch: number; bits: number; rate: number; kind: string } | null = null;
  let ssnd: { at: number; bytes: number } | null = null;
  for (let o = 12; o + 8 <= b.length;) {
    const id = ascii(b, o, 4), n = v.getUint32(o + 4, false);
    if (id === "COMM") comm = { nch: v.getInt16(o + 8, false), bits: v.getInt16(o + 14, false), rate: extended(b, o + 16), kind: aifc && n >= 22 ? ascii(b, o + 26, 4) : "NONE" };
    else if (id === "SSND") { const offset = v.getUint32(o + 8, false); ssnd = { at: o + 16 + offset, bytes: n - 8 - offset }; }
    o += 8 + n + (n & 1);
  }
  if (!comm || !ssnd) throw new AudioFormatError("the AIFF file is missing its COMM or SSND chunk");
  const kinds: Record<string, { float: boolean; little: boolean; bits?: number }> = {
    NONE: { float: false, little: false }, twos: { float: false, little: false }, sowt: { float: false, little: true },
    fl32: { float: true, little: false, bits: 32 }, FL32: { float: true, little: false, bits: 32 }, fl64: { float: true, little: false, bits: 64 }, FL64: { float: true, little: false, bits: 64 },
  };
  const k = kinds[comm.kind];
  if (!k) throw new AudioFormatError(`unsupported AIFF-C compression "${comm.kind}": use uncompressed AIFF`);
  const bits = k.bits ?? comm.bits;
  if (!k.float && ![8, 16, 24, 32].includes(bits)) throw new AudioFormatError(`unsupported AIFF sample size ${bits}-bit`);
  if (comm.nch < 1 || !(comm.rate >= 1000)) throw new AudioFormatError(`not a usable AIFF file (${comm.nch} channels at ${comm.rate} Hz)`);
  return { container: "aiff", encoding: `${k.float ? "float" : "PCM"} ${bits}-bit`, sampleRate: Math.round(comm.rate), channels: deinterleave(b, ssnd.at, ssnd.bytes, comm.nch, bits, k.float, k.little) };
}

/** Decodes a WAV (PCM or float, plain or extensible) or an AIFF / uncompressed AIFF-C file. */
export function decodeAudio(bytes: Uint8Array): DecodedAudio {
  if (bytes.length < 12) throw new AudioFormatError("not an audio file (too short)");
  const head = ascii(bytes, 0, 4), kind = ascii(bytes, 8, 4);
  if (head === "RIFF" && kind === "WAVE") return decodeWav(bytes);
  if (head === "FORM" && (kind === "AIFF" || kind === "AIFC")) return decodeAiff(bytes, kind === "AIFC");
  throw new AudioFormatError("not a WAV or AIFF file");
}

function bessel0(x: number): number {
  let sum = 1, term = 1;
  for (let k = 1; k < 30; k++) { term *= (x / (2 * k)) ** 2; sum += term; if (term < 1e-12 * sum) break; }
  return sum;
}

/**
 * Band-limited resampling: a Kaiser-windowed sinc, 16 zero crossings each side, cut off at the
 * lower Nyquist so a downsampled file does not alias. Same rate: a copy.
 */
export function resample(input: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return input.slice();
  const ratio = from / to, scale = Math.min(1, to / from), zeros = 16, beta = 8.6;
  const half = zeros / scale, i0b = bessel0(beta);
  // The window by |r| in 0…1, tabulated (linear interpolation between entries).
  const N = 4096, win = new Float64Array(N + 2);
  for (let i = 0; i <= N; i++) { const r = i / N; win[i] = bessel0(beta * Math.sqrt(Math.max(0, 1 - r * r))) / i0b; }
  const out = new Float32Array(Math.max(1, Math.round(input.length / ratio)));
  for (let n = 0; n < out.length; n++) {
    const t = n * ratio, lo = Math.max(0, Math.ceil(t - half)), hi = Math.min(input.length - 1, Math.floor(t + half));
    let sum = 0;
    for (let k = lo; k <= hi; k++) {
      const d = t - k, p = (Math.abs(d) / half) * N, j = Math.floor(p);
      const w = j >= N ? 0 : win[j]! + (win[j + 1]! - win[j]!) * (p - j);
      const x = d * scale * Math.PI;
      const sinc = x === 0 ? 1 : Math.sin(x) / x;
      sum += input[k]! * scale * sinc * w;
    }
    out[n] = sum;
  }
  return out;
}

export interface ConvertedSample {
  /** The file to write: RIFF/WAVE, a 16-byte fmt chunk (PCM, 1 channel, 48 kHz, 16-bit) and data. */
  wav: Uint8Array;
  frames: number;
  seconds: number;
  dataBytes: number;
  /** Samples that went past full scale and were clipped (after mixing down and resampling). */
  clipped: number;
  /** What was done, in words (mix-down, resampling, bit depth). */
  steps: string[];
  input: { container: "wav" | "aiff"; encoding: string; sampleRate: number; channels: number; frames: number; seconds: number };
}

/** A 16-bit mono 48 kHz WAV with only fmt and data chunks, as the card's samples are. */
export function encodePcm16Mono(samples: Int16Array): Uint8Array {
  const data = samples.length * 2, out = new Uint8Array(44 + data), v = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46], 0); v.setUint32(4, 36 + data, true); out.set([0x57, 0x41, 0x56, 0x45], 8);
  out.set([0x66, 0x6d, 0x74, 0x20], 12); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, SAMPLE_RATE, true); v.setUint32(28, SAMPLE_RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  out.set([0x64, 0x61, 0x74, 0x61], 36); v.setUint32(40, data, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, samples[i]!, true);
  return out;
}

/** Converts a WAV or AIFF file to the pack format (48 kHz, 16-bit, mono). Deterministic. */
export function convertSample(bytes: Uint8Array): ConvertedSample {
  const a = decodeAudio(bytes);
  const inFrames = a.channels[0]?.length ?? 0;
  if (inFrames === 0) throw new AudioFormatError("the file holds no audio");
  const steps: string[] = [];
  let mono: Float32Array;
  if (a.channels.length === 1) mono = a.channels[0]!;
  else {
    mono = new Float32Array(inFrames);
    for (const ch of a.channels) for (let i = 0; i < inFrames; i++) mono[i]! += ch[i]! / a.channels.length;
    steps.push(`mixed ${a.channels.length} channels down to mono (average)`);
  }
  if (a.sampleRate !== SAMPLE_RATE) { mono = resample(mono, a.sampleRate, SAMPLE_RATE); steps.push(`resampled ${a.sampleRate} Hz → ${SAMPLE_RATE} Hz (windowed sinc)`); }
  if (a.encoding !== "PCM 16-bit") steps.push(`${a.encoding} → PCM 16-bit (rounded, no dither)`);
  const pcm = new Int16Array(mono.length);
  let clipped = 0;
  for (let i = 0; i < mono.length; i++) {
    const x = Math.round(mono[i]! * 32768);
    if (x > 32767 || x < -32768) clipped++;
    pcm[i] = Math.max(-32768, Math.min(32767, x));
  }
  if (!steps.length) steps.push("already 48 kHz, 16-bit, mono: samples copied as they are");
  return {
    wav: encodePcm16Mono(pcm), frames: pcm.length, seconds: pcm.length / SAMPLE_RATE, dataBytes: pcm.length * 2, clipped, steps,
    input: { container: a.container, encoding: a.encoding, sampleRate: a.sampleRate, channels: a.channels.length, frames: inFrames, seconds: inFrames / a.sampleRate },
  };
}
