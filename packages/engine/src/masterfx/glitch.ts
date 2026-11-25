// The Glitch (and the mechanical gesture, which drives it): a tape head over a stereo ring of the
// recent master. The float version of core 1's `glitch` routine, circuit-hacks-rc
// tools/granular_dsp.py:862-990 with use_overload (MIT, (c) 2026 Ghillermo), compared with it in
// emulation. The DSP's two blocks of latency are left out. Pure: the worklet bundle imports it.
import { glitchSize } from "./params.ts";
import type { Frame } from "./dsp.ts";

/** Frames in the ring: 2.7 s (granular_dsp.py:55 RN). */
export const RING = 0x20000;
const BLOCK = 32;
const FADE = 64;
const FADE_STEP = Math.floor(0x7fffff / FADE) / 0x800000;
const FULL = 8_388_608;
const wrap = (i: number): number => i - Math.floor(i / RING) * RING;

export class Glitch {
  readonly left = new Float32Array(RING);
  readonly right = new Float32Array(RING);
  /** The next frame to be recorded. */
  write = 0;
  /** Segments started since the ring was made. */
  segments = 0;
  /** The DSP's 24-bit random generator. */
  seed = 0;
  private on = false;
  private head = 0;
  private start = 0;
  private direction = 1;
  private remaining = 0;
  private phase = 0;
  private level = 0;
  private step = 0;
  private muted = false;
  private silent = false;
  private body = 0;
  private late = false;
  private inBlock = 0;
  private speed = 1;
  private readonly k = [127, 127, 0, 0];

  /** The knobs the DSP reads (GIN +1..+4). */
  set(speed: number, repeat: number, delay: number, chaos: number): void {
    this.k[0] = speed; this.k[1] = repeat; this.k[2] = delay; this.k[3] = chaos;
  }

  private random(): number {
    this.seed = (Math.imul(this.seed, 0x0343fd) + 0x269ec3) & 0xffffff;
    return this.seed;
  }
  /** `now` is the end of the block just recorded, as the DSP's write pointer is. */
  private delayed(now: number): number { return wrap(now - (this.k[2]! * 1024 + 64)); }

  private newSegment(): void {
    this.segments++;
    this.phase = 0;
    this.level = 0;
    this.remaining = FADE;
    this.step = this.muted ? 0 : FADE_STEP;
    if (this.k[1] === 127 && !this.muted) { this.level = 1 - 1 / FULL; this.step = 0; }
    this.body = glitchSize(this.k[1]!) * 2 - 2 * FADE;
  }

  private endSegment(now: number): void {
    const [, repeat, , chaos] = this.k as [number, number, number, number];
    if (repeat < 127) this.head = this.start;
    else this.start = this.head;
    if (chaos !== 0 && chaos < 64) {
      if ((this.random() >> 16) < chaos) {
        const from = this.delayed(now);
        const r = (this.random() & 0x7fffff) / 0x800000;
        this.start = this.head = wrap(from + Math.floor(r * this.k[2]! * 1024));
      }
      this.muted = false;
      let r = this.random() >> 16;
      if ((r + 2 * r) >> 1 < chaos) this.muted = true;
      r = this.random() >> 16;
      if ((r + 2 * r) >> 1 < chaos) this.direction = -this.direction;
    }
    this.newSegment();
  }

  /** Per block: the speed (with the overload's brake) and the late blocks. */
  private blockStart(): void {
    let k1 = this.k[0]!;
    const brake = this.k[3]! - 88;
    if (brake >= 0 && k1 >= 64) k1 = Math.max(64, k1 - brake);
    this.speed = (k1 >= 120 ? 1 : k1 >= 64 ? ((k1 - 64) * 299594) / 0x1000000 : -(64 - k1) / 64) * this.direction;
  }

  private blockEnd(): void {
    const over = this.k[3]! - 64;
    if (over >= 0 && (this.random() >> 16) < over * 2) {
      this.late = !this.late;
      this.head = wrap(this.head + (this.late ? -BLOCK : BLOCK));
    }
  }

  /**
   * Records the frame, and while `playing` replaces it with the tape head's. Returns nothing: `f` is
   * changed in place.
   */
  process(f: Frame, playing: boolean): void {
    const at = this.write;
    this.left[at] = f[0];
    this.right[at] = f[1];
    this.write = wrap(at + 1);
    if (!playing) { this.on = false; return; }
    if (!this.on) {
      this.on = true;
      this.direction = 1;
      this.late = false;
      this.muted = false;
      this.silent = false;
      this.start = this.head = this.delayed(at + BLOCK);
      this.newSegment();
      this.level = 0;
      this.step = FADE_STEP;
      this.inBlock = 0;
    }
    if (this.inBlock === 0) this.blockStart();
    this.level = Math.max(-1, Math.min(1 - 1 / FULL, this.level + this.step));
    const i = Math.floor(this.head);
    const level = this.silent ? 0 : this.level;
    this.silent = false;
    f[0] = this.left[i]! * level;
    f[1] = this.right[i]! * level;
    this.head = wrap(this.head + this.speed);
    // The next phase starts with the sample that ends one: 0 fade-in → 1 body → 2 fade-out → a new segment.
    if (--this.remaining === 0) {
      this.phase++;
      if (this.phase === 1) { this.remaining = this.body; this.step = 0; }
      else if (this.phase === 2) {
        this.remaining = FADE;
        this.step = this.k[1] === 127 ? 0 : -this.level / FADE;
        // As the release candidate's code does: the head register is overwritten with K2 here
        // (granular_dsp.py gl_p2 loads K2 into `a`, which holds the head), so the fade-out, and a
        // continuous Glitch after its first second, read from that place in the ring. The first of those
        // samples is read from outside it (taken as silence).
        this.head = this.k[1]!;
        this.silent = true;
      }
      else this.endSegment(at - this.inBlock + BLOCK);
    }
    this.inBlock = (this.inBlock + 1) % BLOCK;
    if (this.inBlock === 0) this.blockEnd();
  }
}
