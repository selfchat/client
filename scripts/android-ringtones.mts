// Renders selfchat's ringtones to WAV files for Android, which plays a
// file (not Web Audio) when a call rings while the app is closed. The notes
// are the app's own (`src/app/lib/sound-notes.ts`), shaped the way
// `core/sounds.ts` plays them: a soft attack, a quick fade, a gentle low-pass.
//
//   node scripts/android-ringtones.mts
//
// Run it after changing a ringtone's notes, and commit the files it writes.

import { writeFileSync } from "node:fs";
import { SOUNDS, type Note } from "../src/app/lib/sound-notes.ts";
import { RINGTONES } from "../src/app/lib/sound-rules.ts";

const RATE = 44_100;
/** One round and its pause, as the app's loop plays them; Android repeats the file. */
const ROUND_SECONDS = 3;
/** The app's master gain for a sound at full volume. */
const MASTER = 0.5;
const OUT = "src-tauri/gen/android/app/src/main/res/raw";

function wave(kind: Note["wave"], phase: number): number {
  const x = phase - Math.floor(phase);
  switch (kind) {
    case "triangle":
      return 1 - 4 * Math.abs(x - 0.5);
    case "square":
      return x < 0.5 ? 1 : -1;
    case "sawtooth":
      return 2 * x - 1;
    default:
      return Math.sin(2 * Math.PI * x);
  }
}

function render(notes: Note[]): Float32Array {
  const out = new Float32Array(RATE * ROUND_SECONDS);
  for (const n of notes) {
    const peak = n.gain ?? 0.5;
    const start = Math.round((0.01 + n.at) * RATE);
    const len = Math.round(n.length * RATE);
    const [f0, f1] = Array.isArray(n.freq) ? n.freq : [n.freq, n.freq];
    let phase = 0;
    for (let i = 0; i < len && start + i < out.length; i++) {
      const t = i / RATE;
      // An exponential glide and envelope, like exponentialRampToValueAtTime.
      phase += (f0 * Math.pow(f1 / f0, t / n.length)) / RATE;
      const attack = 0.006;
      const env =
        t < attack ? 0.0001 * Math.pow(peak / 0.0001, t / attack) : peak * Math.pow(0.0001 / peak, (t - attack) / (n.length - attack));
      out[start + i] += wave(n.wave, phase) * env * MASTER;
    }
  }
  // The app's 6 kHz low-pass, as a one-pole filter.
  const a = Math.exp((-2 * Math.PI * 6000) / RATE);
  let y = 0;
  for (let i = 0; i < out.length; i++) {
    y = (1 - a) * out[i] + a * y;
    out[i] = Math.max(-1, Math.min(1, y));
  }
  return out;
}

function wav(samples: Float32Array): Buffer {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => data.writeInt16LE(Math.round(s * 32767), i * 2));
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

for (const [setting, sound] of Object.entries(RINGTONES)) {
  const file = `${OUT}/ring_${setting}.wav`;
  writeFileSync(file, wav(render(SOUNDS[sound])));
  console.log(`wrote ${file}`);
}
