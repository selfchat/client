/**
 * The app's sounds, made in code with the Web Audio API: no sound files.
 *
 * Each sound is a few short notes with a soft attack and a quick fade, in
 * A major so they sound like one family (AGENTS.md › Sounds): rising for
 * something arriving or succeeding, falling for something ending or
 * failing, repeating for something waiting on you.
 *
 * The app plays them itself, also while minimised; system notifications
 * stay silent so you never hear two sounds. `playSound` respects your
 * settings, status and muted chats (rules in `lib/sound-rules.ts`), and
 * never plays the same sound twice within a moment. `playLoop` repeats a
 * pattern (ringing) through a handle that stops it at once.
 */
import { api } from "./api";
import { RINGING, RINGTONES, shouldPlay, type Ringtone, type SoundName } from "../lib/sound-rules";
import { useCustomSound } from "../lib/custom-sound";

export type { SoundName } from "../lib/sound-rules";

interface Note {
  /** Hz, or [from, to] for a glide. */
  freq: number | [number, number];
  /** Seconds from the start. */
  at: number;
  /** Seconds. */
  length: number;
  wave?: OscillatorType;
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

const SOUNDS: Record<SoundName, Note[]> = {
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

  // Group calls and voice rooms ---------------------------------------------
  youJoin: [...bell(Cs5, 0, 0.1, 0.45), ...bell(A5, 0.09, 0.2, 0.45)],
  youLeave: [...bell(A5, 0, 0.1, 0.45), ...bell(Cs5, 0.09, 0.2, 0.45)],
  join: [...bell(Cs5, 0, 0.08, 0.25), ...bell(A5, 0.07, 0.14, 0.25)],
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

/** How long one round of a sound lasts, in seconds. */
function duration(name: SoundName): number {
  return Math.max(...SOUNDS[name].map((n) => n.at + n.length));
}

let ctx: AudioContext | null = null;
const lastPlayed: Partial<Record<SoundName, number>> = {};

function audio(): AudioContext | null {
  if (typeof window === "undefined" || !("AudioContext" in window)) return null;
  ctx ??= new AudioContext();
  return ctx;
}

/**
 * Browsers keep audio locked until the first click or key press. Unlock it
 * then, so the first message after opening the app isn't silent.
 */
if (typeof window !== "undefined") {
  const unlock = () => {
    const ac = audio();
    if (ac && ac.state !== "running") void ac.resume();
    if (ac?.state === "running") {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    }
  };
  window.addEventListener("pointerdown", unlock);
  window.addEventListener("keydown", unlock);
  // A loop never outlives the window.
  window.addEventListener("pagehide", () => stopAllLoops());
}

/** A gain node for one sound at `volume` (0 to 100), softened at the top. */
function output(ac: AudioContext, volume: number): GainNode {
  const master = ac.createGain();
  master.gain.value = Math.min(1, volume / 100) * 0.5;
  const soften = ac.createBiquadFilter();
  soften.type = "lowpass";
  soften.frequency.value = 6000;
  master.connect(soften).connect(ac.destination);
  return master;
}

function schedule(ac: AudioContext, name: SoundName, master: GainNode, offset = 0) {
  const start = ac.currentTime + 0.01 + offset;
  for (const n of SOUNDS[name]) {
    const osc = ac.createOscillator();
    osc.type = n.wave ?? "sine";
    const t0 = start + n.at;
    const t1 = t0 + n.length;
    if (Array.isArray(n.freq)) {
      osc.frequency.setValueAtTime(n.freq[0], t0);
      osc.frequency.exponentialRampToValueAtTime(n.freq[1], t1);
    } else {
      osc.frequency.value = n.freq;
    }
    const env = ac.createGain();
    const peak = n.gain ?? 0.5;
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(peak, t0 + 0.006);
    env.gain.exponentialRampToValueAtTime(0.0001, t1);
    osc.connect(env).connect(master);
    osc.start(t0);
    osc.stop(t1 + 0.02);
  }
}

/** Runs `go` once audio is unlocked. */
function whenRunning(go: (ac: AudioContext) => void) {
  const ac = audio();
  if (!ac) return;
  if (ac.state === "running") return go(ac);
  // Resuming is quick; play once it has.
  void ac.resume().then(() => ac.state === "running" && go(ac));
}

/** Decodes a sound file (for checking one you pick). */
export async function decodeSound(data: ArrayBuffer): Promise<AudioBuffer> {
  const ac = audio();
  if (!ac) throw new Error("Sound isn't available here.");
  return ac.decodeAudioData(data);
}

/** A data URL's bytes, decoded here: the app's content policy doesn't let fetch read data URLs. */
function dataBytes(url: string): ArrayBuffer {
  const raw = atob(url.slice(url.indexOf(",") + 1));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes.buffer;
}

let custom: { data: string; buffer: Promise<AudioBuffer> } | null = null;

/** Your own message sound, decoded once. */
function customBuffer(data: string): Promise<AudioBuffer> {
  if (custom?.data !== data) custom = { data, buffer: decodeSound(dataBytes(data)) };
  return custom.buffer;
}

/** Plays your own sound file at `volume`. */
function playFile(ac: AudioContext, data: string, volume: number) {
  void customBuffer(data)
    .then((buffer) => {
      const src = ac.createBufferSource();
      src.buffer = buffer;
      const gain = ac.createGain();
      gain.gain.value = Math.min(1, volume / 100);
      src.connect(gain).connect(ac.destination);
      src.start();
    })
    .catch(() => schedule(ac, "message", output(ac, volume)));
}

/**
 * Plays a sound now at `volume` (0 to 100), ignoring settings. For
 * previews. A new message uses your own sound when you've picked one.
 */
export function playRaw(name: SoundName, volume: number, { builtIn = false }: { builtIn?: boolean } = {}) {
  if (volume <= 0) return;
  const own = name === "message" && !builtIn ? useCustomSound.getState().sound : null;
  whenRunning((ac) => (own ? playFile(ac, own.data, volume) : schedule(ac, name, output(ac, volume))));
}

/** The ringing pattern for a ringtone setting. */
export function ringtoneSound(ringtone: string): SoundName {
  return RINGTONES[ringtone as Ringtone] ?? RINGTONES.chime;
}

async function settings() {
  try {
    return (await api.getState()).settings;
  } catch {
    return null;
  }
}

/**
 * Plays a sound if your settings and status allow it. `muted` and
 * `mention` describe the chat it's for.
 */
export async function playSound(name: SoundName, opts: { muted?: boolean; mention?: boolean } = {}) {
  const s = await settings();
  if (!s) return;
  const now = Date.now();
  if (!shouldPlay(name, { now, settings: s, lastPlayed, ...opts })) return;
  lastPlayed[name] = now;
  playRaw(name, RINGING.includes(name) ? s.ringVolume : s.soundVolume);
}

// Loops ----------------------------------------------------------------------

export interface LoopHandle {
  /** Ends it at once, with a short fade so it doesn't click. */
  stop(): void;
}

const loops = new Map<SoundName, LoopHandle>();

/** Stops every loop (the window is closing). */
export function stopAllLoops() {
  for (const l of [...loops.values()]) l.stop();
}

/**
 * Plays `name` again and again with a pause (ringing, ringback) until the
 * handle stops it, or after `maxMs` (then `onTimeout` runs). Never two of
 * the same at once: starting one stops the last. `volume` overrides the
 * settings (for previews); otherwise your settings decide whether it plays.
 */
export async function playLoop(
  name: SoundName,
  { every = 3000, maxMs, onTimeout, volume }: { every?: number; maxMs?: number; onTimeout?: () => void; volume?: number } = {},
): Promise<LoopHandle> {
  loops.get(name)?.stop();
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let limit: ReturnType<typeof setTimeout> | undefined;
  let master: GainNode | null = null;
  const handle: LoopHandle = {
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      clearTimeout(limit);
      if (loops.get(name) === handle) loops.delete(name);
      const ac = audio();
      if (ac && master) {
        const g = master.gain;
        g.cancelScheduledValues(ac.currentTime);
        g.setValueAtTime(g.value, ac.currentTime);
        g.linearRampToValueAtTime(0, ac.currentTime + 0.06);
        const m = master;
        setTimeout(() => m.disconnect(), 120);
      }
    },
  };
  loops.set(name, handle);

  let level = volume;
  if (level === undefined) {
    const s = await settings();
    if (!s || !shouldPlay(name, { now: Date.now(), settings: s })) {
      handle.stop();
      return handle;
    }
    level = RINGING.includes(name) ? s.ringVolume : s.soundVolume;
  }
  if (stopped || level <= 0) return handle;
  const vol = level;
  whenRunning((ac) => {
    if (stopped) return;
    master = output(ac, vol);
    const round = () => !stopped && master && schedule(ac, name, master);
    round();
    timer = setInterval(round, Math.max(every, duration(name) * 1000 + 300));
  });
  if (maxMs) {
    limit = setTimeout(() => {
      if (stopped) return;
      handle.stop();
      onTimeout?.();
    }, maxMs);
  }
  return handle;
}

/** How often the ringtone repeats while a call rings this device. */
const RING_EVERY_MS = 3000;

/**
 * Rings until the returned function is called. Silent in Do not disturb;
 * otherwise at your sound volume, whatever your message sound settings.
 */
export function startRinging(): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  void (async () => {
    let s;
    try {
      s = (await api.getState()).settings;
    } catch {
      return;
    }
    const now = Date.now();
    if (stopped || (s.status === "doNotDisturb" && (s.statusUntil == null || s.statusUntil > now))) return;
    const volume = Math.max(s.soundVolume, 30);
    playRaw("ring", volume);
    timer = setInterval(() => playRaw("ring", volume), RING_EVERY_MS);
  })();
  return () => {
    stopped = true;
    if (timer) clearInterval(timer);
  };
}

/**
 * Rings this device until the returned function is called: your ringtone,
 * at the ringing volume, unless Do not disturb says not to.
 */
export function startRinging(): () => void {
  let handle: LoopHandle | null = null;
  let stopped = false;
  void (async () => {
    const s = await settings();
    if (!s || stopped) return;
    const loop = await playLoop(ringtoneSound(s.ringtone));
    if (stopped) loop.stop();
    else handle = loop;
  })();
  return () => {
    stopped = true;
    handle?.stop();
  };
}
