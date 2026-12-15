// Renders selfchat's ringtone to a WAV file for Android, which plays a file
// (not Web Audio) when a call rings while the app is closed. It's the app's
// own sound (`src/app/lib/sound-notes.ts` and `sound-synth.ts`).
//
//   node scripts/android-ringtone.mts
//
// Run it after changing the ringtone, and commit the file it writes.

import { writeFileSync } from "node:fs";
import { SOUNDS } from "../src/app/lib/sound-notes.ts";
import { renderSound } from "../src/app/lib/sound-synth.ts";

const RATE = 44_100;
/** One round and its rest, as the app's loop plays them; Android repeats the file. */
const ROUND_SECONDS = 3.6;
const FILE = "src-tauri/gen/android/app/src/main/res/raw/ring.wav";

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

const [left, right] = renderSound(SOUNDS.ring, RATE);
// One channel: a phone's speaker is.
const round = new Float32Array(Math.round(RATE * ROUND_SECONDS));
for (let i = 0; i < Math.min(round.length, left.length); i++) round[i] = (left[i] + right[i]) / 2;
writeFileSync(FILE, wav(round));
console.log(`wrote ${FILE}`);
