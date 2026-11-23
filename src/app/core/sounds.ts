/**
 * The app's sounds, made in code with the Web Audio API: no sound files.
 *
 * Each sound is a few short notes with a soft attack and a quick fade.
 * The app plays them itself, also while minimised; system notifications
 * stay silent so you never hear two sounds.
 * `playSound` respects your settings and status, and never plays the same
 * sound twice within a moment, so a burst of messages makes one sound.
 */
import { api } from "./api";

export type SoundName = "message" | "sent" | "ring";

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

const SOUNDS: Record<SoundName, Note[]> = {
  // Two bright, soft notes rising a fourth: "you've got a message".
  message: [
    { freq: 880, at: 0, length: 0.16, wave: "sine", gain: 0.55 },
    { freq: 880 * 2, at: 0, length: 0.08, wave: "sine", gain: 0.06 },
    { freq: 1174.66, at: 0.085, length: 0.32, wave: "sine", gain: 0.6 },
    { freq: 1174.66 * 2, at: 0.085, length: 0.12, wave: "sine", gain: 0.06 },
  ],
  // A short, quiet upward blip.
  sent: [{ freq: [520, 860], at: 0, length: 0.09, wave: "sine", gain: 0.35 }],
  // A friend is calling: two soft two-note chimes, repeated by `startRinging`.
  ring: [
    { freq: 660, at: 0, length: 0.22, wave: "sine", gain: 0.5 },
    { freq: 880, at: 0.18, length: 0.32, wave: "sine", gain: 0.55 },
    { freq: 660, at: 0.7, length: 0.22, wave: "sine", gain: 0.5 },
    { freq: 880, at: 0.88, length: 0.32, wave: "sine", gain: 0.55 },
  ],
};

/** The same sound won't play again within this long. */
const MIN_GAP_MS = 1200;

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
}

/** Plays a sound now at `volume` (0 to 100), ignoring settings. For previews. */
export function playRaw(name: SoundName, volume: number) {
  const ac = audio();
  if (!ac || volume <= 0) return;
  if (ac.state !== "running") {
    // Resuming is quick; play once it has.
    void ac.resume().then(() => ac.state === "running" && schedule(ac, name, volume));
    return;
  }
  schedule(ac, name, volume);
}

function schedule(ac: AudioContext, name: SoundName, volume: number) {
  const master = ac.createGain();
  master.gain.value = Math.min(1, volume / 100) * 0.5;
  // Takes the edge off the top end.
  const soften = ac.createBiquadFilter();
  soften.type = "lowpass";
  soften.frequency.value = 6000;
  master.connect(soften).connect(ac.destination);

  const start = ac.currentTime + 0.01;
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

/** Plays a sound if your settings and status allow it. */
export async function playSound(name: SoundName) {
  const now = Date.now();
  if (now - (lastPlayed[name] ?? 0) < MIN_GAP_MS) return;
  lastPlayed[name] = now;
  let s;
  try {
    s = (await api.getState()).settings;
  } catch {
    return;
  }
  const dnd = s.status === "doNotDisturb" && (s.statusUntil == null || s.statusUntil > now);
  if (dnd) return;
  if (name === "message" && !s.soundMessages) return;
  if (name === "sent" && !s.soundSent) return;
  playRaw(name, s.soundVolume);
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
