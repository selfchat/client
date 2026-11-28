/**
 * The notes of every selfchat sound: a sound is a list of notes, played by
 * `core/sounds.ts` with Web Audio. Kept apart, with no browser code, so the
 * same notes can be rendered elsewhere: `scripts/android-ringtones.mts`
 * makes the ringtones Android plays for a call while the app is closed.
 */

import type { SoundName } from "./sound-rules";

export interface Note {
  /** Hz, or [from, to] for a glide. */
  freq: number | [number, number];
  /** Seconds from the start. */
  at: number;
  /** Seconds. */
  length: number;
  wave?: "sine" | "triangle" | "square" | "sawtooth";
  /** 0 to 1, before the master volume. */
  gain?: number;
}

// A major: A4 440, C#5 554.37, E5 659.25, A5 880, C#6 1108.73, E6 1318.51.
const A3 = 220, E3 = 164.81, Cs4 = 277.18, E4 = 329.63, A4 = 440, Cs5 = 554.37, D5 = 587.33, E5 = 659.25;
const A5 = 880, Cs6 = 1108.73, D6 = 1174.66, E6 = 1318.51, A6 = 1760;

/** A note with a quiet octave above it, which makes it ring like a bell. */
const bell = (freq: number, at: number, length: number, gain = 0.5): Note[] => [
  { freq, at, length, wave: "sine", gain },
  { freq: freq * 2, at, length: length * 0.4, wave: "sine", gain: gain * 0.1 },
];

export const SOUNDS: Record<SoundName, Note[]> = {
  // Messages -----------------------------------------------------------------
  // Two bright, soft notes rising a fourth: "you've got a message".
  message: [...bell(A5, 0, 0.16, 0.55), ...bell(D6, 0.085, 0.32, 0.6)],
  // A short, quiet upward blip.
  sent: [{ freq: [520, 860], at: 0, length: 0.09, wave: "sine", gain: 0.35 }],
  // The message chime with a third note on top.
  mention: [...bell(A5, 0, 0.14, 0.5), ...bell(D6, 0.08, 0.18, 0.55), ...bell(A6, 0.17, 0.3, 0.45)],
  // One quiet note, for the chat you're reading.
  reading: bell(A5, 0, 0.12, 0.22),
  // A short low falling note.
  notSent: [{ freq: [A4, E4], at: 0, length: 0.24, wave: "triangle", gain: 0.4 }],

  // Calls --------------------------------------------------------------------
  // Ringtones: each one round of a repeating pattern.
  ringChime: [...bell(A5, 0, 0.2), ...bell(Cs6, 0.15, 0.2), ...bell(E6, 0.3, 0.35), ...bell(A5, 0.75, 0.2), ...bell(Cs6, 0.9, 0.2), ...bell(E6, 1.05, 0.4)],
  ringBells: [...bell(Cs6, 0, 0.25), ...bell(A5, 0.25, 0.25), ...bell(Cs6, 0.5, 0.25), ...bell(A5, 0.75, 0.4)],
  ringPulse: [...bell(E5, 0, 0.18, 0.55), ...bell(E5, 0.3, 0.18, 0.55), ...bell(E5, 0.6, 0.3, 0.55)],
  // While your call rings them: quieter, low and steady.
  ringback: [
    { freq: A4, at: 0, length: 0.9, wave: "sine", gain: 0.22 },
    { freq: Cs5, at: 0, length: 0.9, wave: "sine", gain: 0.16 },
  ],
  callConnected: [...bell(E5, 0, 0.12, 0.45), ...bell(A5, 0.1, 0.22, 0.5)],
  callEnded: [...bell(A5, 0, 0.12, 0.45), ...bell(E5, 0.1, 0.26, 0.45)],
  noAnswer: [...bell(A5, 0, 0.14, 0.4), ...bell(E5, 0.14, 0.14, 0.4), ...bell(Cs5, 0.28, 0.32, 0.4)],
  // A short double tone, unlike Ended.
  declined: [
    { freq: Cs5, at: 0, length: 0.12, wave: "triangle", gain: 0.35 },
    { freq: Cs5, at: 0.2, length: 0.12, wave: "triangle", gain: 0.35 },
  ],
  dropped: [{ freq: [A4, E4], at: 0, length: 0.2, wave: "sine", gain: 0.45 }, ...bell(Cs4, 0.2, 0.3, 0.35)],
  reconnected: [{ freq: [E5, A5], at: 0, length: 0.1, wave: "sine", gain: 0.3 }],
  // The message chime's shape, a little lower.
  missedCall: [...bell(A4, 0, 0.16, 0.55), ...bell(D5, 0.085, 0.32, 0.55)],

  // Group calls and voice channels ---------------------------------------------
  youJoin: [...bell(Cs5, 0, 0.1, 0.45), ...bell(A5, 0.09, 0.2, 0.45)],
  youLeave: [...bell(A5, 0, 0.1, 0.45), ...bell(Cs5, 0.09, 0.2, 0.45)],
  join: [...bell(Cs5, 0, 0.08, 0.25), ...bell(A5, 0.07, 0.14, 0.25)],
  // Someone shares their screen: three notes up; stopping, the same down.
  shareStarted: [...bell(A5, 0, 0.07, 0.25), ...bell(Cs6, 0.07, 0.07, 0.25), ...bell(E6, 0.14, 0.16, 0.25)],
  shareStopped: [...bell(E6, 0, 0.07, 0.25), ...bell(Cs6, 0.07, 0.07, 0.25), ...bell(A5, 0.14, 0.16, 0.25)],
  leave: [...bell(A5, 0, 0.08, 0.25), ...bell(Cs5, 0.07, 0.14, 0.25)],
  mute: [{ freq: [E4, A3], at: 0, length: 0.07, wave: "triangle", gain: 0.35 }],
  unmute: [{ freq: [A3, E4], at: 0, length: 0.07, wave: "triangle", gain: 0.35 }],
  deafen: [
    { freq: A3, at: 0, length: 0.07, wave: "triangle", gain: 0.35 },
    { freq: E3, at: 0.08, length: 0.09, wave: "triangle", gain: 0.35 },
  ],
  undeafen: [
    { freq: E3, at: 0, length: 0.07, wave: "triangle", gain: 0.35 },
    { freq: A3, at: 0.08, length: 0.09, wave: "triangle", gain: 0.35 },
  ],
  pttOn: [{ freq: A6, at: 0, length: 0.025, wave: "sine", gain: 0.15 }],
  pttOff: [{ freq: E6, at: 0, length: 0.025, wave: "sine", gain: 0.15 }],
};
