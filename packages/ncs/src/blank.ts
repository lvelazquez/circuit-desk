// A new, empty project with the defaults a new device project has, as far as the parts read here
// go. Used by tests and by "New project from template" (the built-in Blank template). Its synth
// patch bytes are left at 0, not the device's initial patch (not yet checked against a device).
import * as L from "./layout.ts";

/** An empty project as the device would save it, as far as the parts we read go. */
export function blankProject(name = "Blank"): Uint8Array {
  const b = new Uint8Array(L.SESS_SIZE);
  const v = new DataView(b.buffer);
  for (let i = 0; i < 4; i++) b[i] = L.MAGIC.charCodeAt(i);
  v.setUint32(L.HEADER_SIZE_AT, L.SESS_SIZE, true);
  for (let i = 0; i < Math.min(name.length, L.NAME_LEN); i++) b[L.NAME_AT + i] = name.charCodeAt(i);
  b[L.TEMPO_AT] = 120; b[L.SWING_AT] = 50; b[L.SWING_SYNC_AT] = 3;
  // Sound settings as a new project has them (Programmer's Reference defaults; drum decay 127, the
  // value most card projects keep): without them every track would sit at level 0.
  const P = L.PROJECT_PARAMS;
  b[P + 8] = 2; b[P + 9] = 64; b[P + 10] = 64;                          // reverb: Large Room
  b.set([64, 20, 64, 127, 4, 5], P + 24);                               // delay: time, sync, feedback, width, ratio, slew
  for (let t = 0; t < 4; t++) b.set([4, 0, 50, 70, 0], P + 32 + 5 * t); // sidechains off
  b.set([100, 100, 100, 100, 64, 64, 64, 64], P + 52);                  // levels, pans
  for (let d = 0; d < 4; d++) b.set([0, 100, 64, 127, 0, 64, 64], L.DRUM_BLOCK + d * L.DRUM_RECORD);
  for (let track = 0; track < 4; track++) {
    for (let index = 0; index < L.PATTERNS_PER_TRACK; index++) {
      const o = L.notePatternOffset(track, index);
      for (let s = 0; s < L.NSTEPS; s++) {
        b[o + s * L.STEP + 1] = 7;
        for (let u = 0; u < L.UNITS; u++) b[o + s * L.STEP + 4 + 4 * u + 3] = 0x60;
      }
      b[o + L.SETT] = 0x0f; b[o + L.SETT + 2] = 3;
      b.fill(0xff, o + L.LANE0, o + L.PAT);
      const d = L.drumPatternOffset(track, index);
      b.fill(7, d + 32, d + 64); b.fill(0xff, d + 64, d + 96);
      b[d + L.DSETT] = 0x0f; b[d + L.DSETT + 2] = 3;
      b.fill(0xff, d + L.DLANE0, d + L.DPAT);
    }
  }
  return b;
}
