/**
 * Every selfchat sound: layers of notes on the instruments in
 * `sound-synth.ts`. One set for the whole app, and one ringtone. No browser
 * code here, so `scripts/android-ringtone.mts` can render the ringtone
 * Android plays for a call while the app is closed.
 *
 * What tells them apart is the instrument and the rhythm, not only the
 * notes: messages are struck wood, calls are soft chords, coming and going
 * has a breath of air, your own controls are quick steps up or down, and trouble breaks up.
 */

import type { SoundName } from "./sound-rules";
import type { Layer, Sound, Tone } from "./sound-synth";

// A major, with the sixth and second for colour.
const A3 = 220, B3 = 246.94, D4 = 293.66, E4 = 329.63, Fs4 = 369.99, A4 = 440, B4 = 493.88;
const Cs5 = 554.37, E5 = 659.25, Fs5 = 739.99, A5 = 880, B5 = 987.77, Cs6 = 1108.73, E6 = 1318.51;

const on = (tone: Tone) => (freq: Layer["freq"], at: number, length: number, gain = 1, pan = 0): Layer => ({ tone, freq, at, length, gain, pan });
const wood = on("mallet");
const keys = on("keys");
const glass = on("glass");
const bubble = on("bubble");
const pad = on("pad");
const glide = on("glide");
const thud = on("thud");
const tick = on("tick");
const air = on("air");

export const SOUNDS: Record<SoundName, Sound> = {
  // Messages -----------------------------------------------------------------
  // Two notes on wood, rising a fourth, with a glint of glass on the second.
  message: { level: 0.26, room: 0.2, layers: [wood(E5, 0, 0.3, 0.75, -0.1), wood(A5, 0.1, 0.5, 1, 0.1), glass(E6, 0.1, 0.35, 0.09, 0.2)] },
  // The same start, then one more step up: the same family, but for you.
  mention: { level: 0.28, room: 0.22, layers: [wood(E5, 0, 0.3, 0.7, -0.2), wood(A5, 0.1, 0.35, 0.85), wood(Cs6, 0.24, 0.55, 1, 0.2), glass(Cs6, 0.24, 0.5, 0.14, 0.2)] },
  // A small bubble leaving: no tune, as you hear it often.
  sent: { level: 0.12, room: 0.08, layers: [bubble([420, 900], 0.01, 0.1, 0.8), air([900, 3000], 0, 0.14, 0.3)] },
  // One soft low note, for the chat you're reading.
  reading: { level: 0.08, room: 0.12, layers: [keys(Cs5, 0, 0.22)] },
  // Two low steps down.
  notSent: { level: 0.19, room: 0.12, layers: [keys(Fs4, 0, 0.2, 0.85), keys(D4, 0.15, 0.4)] },

  // Calls --------------------------------------------------------------------
  // The ringtone: one calm round that climbs, rests and comes home.
  ring: {
    level: 0.36,
    room: 0.25,
    layers: [
      ...[wood(A4, 0, 0.6, 0.75, -0.2), wood(E5, 0.2, 0.6, 0.8, -0.05), wood(A5, 0.4, 0.6, 0.85, 0.1), wood(Cs6, 0.6, 0.9, 1, 0.2)],
      ...[wood(B5, 1.1, 0.6, 0.85, 0.1), wood(E5, 1.3, 0.6, 0.65, -0.15), wood(A5, 1.5, 1, 0.95)],
      ...[keys(A3, 0, 1.1, 0.3), keys(E4, 0, 1.1, 0.2), keys(D4, 1.1, 1.2, 0.28), keys(Fs4, 1.1, 1.2, 0.18)],
      glass(Cs6, 0.6, 0.8, 0.1, 0.3),
    ],
  },
  // While your call rings them: a soft chord breathing in and out.
  ringback: { level: 0.16, room: 0.25, layers: [pad(A3, 0, 1.3, 1, -0.15), pad(E4, 0.05, 1.25, 0.6, 0.15)] },
  // A chord opening up.
  callConnected: { level: 0.25, room: 0.22, layers: [keys(A4, 0, 0.5, 0.8, -0.2), keys(E5, 0.05, 0.5, 0.8), keys(Cs6, 0.1, 0.6, 0.7, 0.2)] },
  // Two chords settling low.
  callEnded: { level: 0.23, room: 0.15, layers: [keys(Cs5, 0, 0.24, 0.8, 0.1), keys(A4, 0, 0.24, 0.6, 0.1), keys(E4, 0.16, 0.5, 1, -0.1), keys(A3, 0.16, 0.5, 0.8, -0.1)] },
  // Three slow steps down that don't quite arrive.
  noAnswer: { level: 0.21, room: 0.2, layers: [keys(E5, 0, 0.4, 0.85), keys(Cs5, 0.22, 0.4, 0.85), keys(B4, 0.46, 0.65), keys(Fs4, 0.46, 0.65, 0.45)] },
  // Two dull knocks.
  declined: { level: 0.14, room: 0.05, layers: [thud(165, 0, 0.11), thud(139, 0.14, 0.18)] },
  // A falling line breaking up.
  dropped: { level: 0.2, room: 0.1, layers: [glide([440, 415], 0, 0.08), glide([370, 330], 0.11, 0.08, 0.8), glide([277, 196], 0.22, 0.2, 0.65)] },
  // The line mended: a glide up that lands on a note.
  reconnected: { level: 0.15, room: 0.15, layers: [glide([277, 440], 0, 0.13, 0.5), wood(A5, 0.13, 0.4)] },
  // Two taps of the same note, then one left hanging.
  missedCall: { level: 0.25, room: 0.2, layers: [wood(A5, 0, 0.3, 0.85), wood(A5, 0.13, 0.3, 0.65), wood(Fs5, 0.34, 0.6), keys(B3, 0.34, 0.6, 0.3)] },

  // Group calls and voice channels ---------------------------------------------
  // A door opening and closing.
  youJoin: { level: 0.22, room: 0.18, layers: [air([300, 1500], 0, 0.22, 0.28), keys(A4, 0.05, 0.28, 0.75, -0.1), keys(E5, 0.14, 0.45, 1, 0.1)] },
  youLeave: { level: 0.2, room: 0.18, layers: [keys(E5, 0, 0.24, 0.85, 0.1), keys(A4, 0.1, 0.4, 1, -0.1), air([1500, 280], 0.06, 0.24, 0.28)] },
  // Someone else: two light, low taps on wood, up or down.
  join: { level: 0.12, room: 0.12, layers: [wood(Fs4, 0, 0.14, 0.8), wood(B4, 0.065, 0.26)] },
  leave: { level: 0.11, room: 0.12, layers: [wood(B4, 0, 0.14, 0.8), wood(Fs4, 0.075, 0.26)] },
  // Someone shares their screen: a curtain of glass opening; stopping, it
  // closes on two.
  shareStarted: { level: 0.13, room: 0.25, layers: [air([400, 3600], 0, 0.3, 0.3), glass(A5, 0.12, 0.3, 0.6, -0.3), glass(Cs6, 0.17, 0.3, 0.6), glass(E6, 0.22, 0.45, 0.6, 0.3)] },
  shareStopped: { level: 0.12, room: 0.18, layers: [glass(E6, 0, 0.16, 0.55, 0.2), glass(A5, 0.09, 0.3, 0.8, -0.1), air([2400, 300], 0, 0.2, 0.2)] },

  // Your own controls: quick round notes, down for off and up for on. Your
  // microphone is two; sound off and on is three, reaching lower.
  mute: { level: 0.12, room: 0.04, layers: [keys(E5, 0, 0.1, 0.8), keys(A4, 0.06, 0.16)] },
  unmute: { level: 0.12, room: 0.04, layers: [keys(A4, 0, 0.1, 0.8), keys(E5, 0.06, 0.16)] },
  deafen: { level: 0.13, room: 0.06, layers: [keys(E5, 0, 0.1, 0.8), keys(A4, 0.06, 0.1, 0.9), keys(E4, 0.12, 0.22)] },
  undeafen: { level: 0.13, room: 0.06, layers: [keys(E4, 0, 0.1, 0.9), keys(A4, 0.06, 0.1, 0.8), keys(E5, 0.12, 0.2)] },
  pttOn: { level: 0.03, layers: [tick(2200, 0, 0.035)] },
  pttOff: { level: 0.028, layers: [tick(1000, 0, 0.04)] },
};
