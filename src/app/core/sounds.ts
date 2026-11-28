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
import { SOUNDS } from "../lib/sound-notes";

export type { SoundName } from "../lib/sound-rules";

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
