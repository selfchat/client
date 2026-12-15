/**
 * selfchat's instruments: turns a sound (layers of notes on different
 * instruments, and how much room is around them) into samples. Plain maths
 * with no browser code, so the app (`core/sounds.ts`) and the ringtone
 * Android plays while the app is closed (`scripts/android-ringtone.mts`)
 * are the same sound to the last sample.
 */

export type Tone =
  /** Struck wood, like a thumb piano: warm, a soft knock, gone quickly. */
  | "mallet"
  /** A soft electric piano: round and full. */
  | "keys"
  /** Glass and small bells: bright, uneven overtones, a long tail. */
  | "glass"
  /** A bubble or drop: one round note that bends up into place. */
  | "bubble"
  /** A soft chord that swells in, for underneath. */
  | "pad"
  /** A plain note that can glide. */
  | "glide"
  /** A low, dull knock. */
  | "thud"
  /** A small switch click. */
  | "tick"
  /** A breath of air sweeping between two pitches. */
  | "air";

export interface Layer {
  tone: Tone;
  /** Hz, or [from, to] to sweep. */
  freq: number | [number, number];
  /** Seconds from the start. */
  at: number;
  /** Seconds until it has faded away. */
  length: number;
  /** Against the sound's other layers, 0 to 1. */
  gain?: number;
  /** -1 (left) to 1 (right). */
  pan?: number;
}

export interface Sound {
  layers: Layer[];
  /** How loud the whole sound is, 0 to 1. Evened out, so 0.5 sounds alike on every sound. */
  level: number;
  /** How much room is around it: 0 is dry, 1 is a hall. */
  room?: number;
}

const TAU = 2 * Math.PI;

/** Noise that's the same every time, so a sound never changes between plays. */
function noise(seed: number) {
  let s = seed | 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s | 0) / 2147483648;
  };
}

/** Overtones: [times the note, loudness, how much quicker it fades]. */
const PARTIALS: Partial<Record<Tone, [number, number, number][]>> = {
  mallet: [
    [1, 1, 1],
    [2, 0.12, 1.6],
    [3.93, 0.16, 4],
    [9.2, 0.04, 9],
  ],
  glass: [
    [1, 1, 1],
    [1.003, 0.5, 1.1],
    [2.76, 0.42, 1.7],
    [5.4, 0.14, 2.6],
  ],
};

/**
 * Adds one fading sine to `out`. Each sample is the last one turned a
 * little and shrunk a little, which is far quicker than a sine each time.
 */
function addRing(out: Float32Array, freq: number, amp: number, decay: number, phase: number, rate: number) {
  if (freq > rate * 0.45) return;
  const shrink = Math.exp(-decay / rate);
  const c = shrink * Math.cos((TAU * freq) / rate);
  const s = shrink * Math.sin((TAU * freq) / rate);
  let x = amp * Math.cos(phase);
  let y = amp * Math.sin(phase);
  for (let i = 0; i < out.length; i++) {
    out[i]! += y;
    const next = x * c - y * s;
    y = x * s + y * c;
    x = next;
  }
}

function renderLayer(l: Layer, rate: number, seed: number): Float32Array {
  const n = Math.ceil(l.length * rate);
  const out = new Float32Array(n);
  const [f0, f1] = Array.isArray(l.freq) ? l.freq : [l.freq, l.freq];
  const rnd = noise(seed);
  /** Fades to a thousandth over the layer's length. */
  const fade = (t: number, faster = 1) => Math.exp((-6.9 * faster * t) / l.length);
  const attack = (t: number, secs: number) => (t < secs ? 0.5 - 0.5 * Math.cos((Math.PI * t) / secs) : 1);

  switch (l.tone) {
    case "mallet":
    case "glass": {
      for (const [mul, amp, faster] of PARTIALS[l.tone]!) addRing(out, f0 * mul, amp, (6.9 * faster) / l.length, 0, rate);
      const knock = l.tone === "mallet" ? 0.16 : 0.04;
      let low = 0;
      for (let i = 0; i < n; i++) {
        const t = i / rate;
        // The stick touching the bar.
        low += 0.2 * (rnd() - low);
        out[i] = attack(t, 0.004) * (out[i]! + knock * low * Math.exp(-t * 420));
      }
      break;
    }
    case "keys": {
      // One sine bending another: bright as it's struck, then round.
      for (let i = 0; i < n; i++) {
        const t = i / rate;
        const bend = 1.1 * Math.exp(-t * 9) * Math.sin(TAU * f0 * t);
        const body = Math.sin(TAU * f0 * t + bend) + 0.35 * Math.sin(TAU * f0 * 1.004 * t + bend * 0.6);
        out[i] = attack(t, 0.008) * fade(t) * body;
      }
      break;
    }
    case "bubble": {
      let phase = 0;
      for (let i = 0; i < n; i++) {
        const t = i / rate;
        // Starts a fifth under and snaps up into the note.
        const bend = Array.isArray(l.freq) ? f0 * Math.pow(f1 / f0, Math.min(1, t / (l.length * 0.6))) : f0 * (1 - 0.36 * Math.exp(-t * 70));
        phase += bend / rate;
        out[i] = attack(t, 0.004) * fade(t) * (Math.sin(TAU * phase) + 0.18 * fade(t, 2) * Math.sin(TAU * 2 * phase));
      }
      break;
    }
    case "glide": {
      let phase = 0;
      for (let i = 0; i < n; i++) {
        const t = i / rate;
        phase += (f0 * Math.pow(f1 / f0, t / l.length)) / rate;
        const end = Math.min(1, (l.length - t) / (l.length * 0.45));
        out[i] = attack(t, 0.012) * end * (Math.sin(TAU * phase) + 0.22 * Math.sin(TAU * 3 * phase) + 0.1 * Math.sin(TAU * 5 * phase));
      }
      break;
    }
    case "pad": {
      const rise = l.length * 0.35;
      for (const detune of [0.997, 1, 1.0035]) {
        for (let h = 1; h <= 4; h++) addRing(out, f0 * detune * h, 0.35 / (h * h), 0, h * detune * 40, rate);
      }
      for (let i = 0; i < n; i++) {
        const t = i / rate;
        out[i]! *= attack(t, rise) * (t > rise ? 0.5 + 0.5 * Math.cos((Math.PI * (t - rise)) / (l.length - rise)) : 1);
      }
      break;
    }
    case "thud": {
      let phase = 0;
      let low = 0;
      for (let i = 0; i < n; i++) {
        const t = i / rate;
        phase += (Array.isArray(l.freq) ? f0 * Math.pow(f1 / f0, t / l.length) : f0 * (1 + 0.9 * Math.exp(-t * 60))) / rate;
        low += 0.12 * (rnd() - low);
        out[i] = attack(t, 0.002) * (fade(t) * Math.sin(TAU * phase) + 1.1 * low * Math.exp(-t * 160));
      }
      break;
    }
    case "tick":
    case "air": {
      // Noise through a narrow filter: still for a tick, sweeping for air.
      let a = 0;
      let b = 0;
      const narrow = l.tone === "tick" ? 0.35 : 0.55;
      for (let i = 0; i < n; i++) {
        const t = i / rate;
        const f = f0 * Math.pow(f1 / f0, t / l.length);
        const g = 2 * Math.sin(Math.PI * Math.min(0.16, f / rate));
        b += g * a;
        a += g * (rnd() - b - narrow * a);
        const env = l.tone === "tick" ? attack(t, 0.0008) * fade(t) : Math.pow(Math.sin(Math.PI * Math.min(1, t / l.length)), 1.6);
        out[i] = a * env;
      }
      break;
    }
  }
  return out;
}

/** A small room: echoes of different lengths, smeared, darker each time round. */
function reverb(input: Float32Array, rate: number, offset: number, room: number): Float32Array {
  const out = new Float32Array(input.length);
  for (const ms of [29.7, 37.1, 41.1, 43.7]) {
    const size = Math.floor(((ms + offset) / 1000) * rate);
    const buf = new Float32Array(size);
    const keep = 0.6 + 0.24 * room;
    let dark = 0;
    for (let i = 0, p = 0; i < input.length; i++, p = (p + 1) % size) {
      const v = buf[p]!;
      dark += 0.45 * (v - dark);
      buf[p] = input[i]! + keep * dark;
      out[i]! += v * 0.25;
    }
  }
  for (const ms of [5, 1.7]) {
    const size = Math.floor(((ms + offset * 0.1) / 1000) * rate);
    const buf = new Float32Array(size);
    for (let i = 0, p = 0; i < out.length; i++, p = (p + 1) % size) {
      const v = buf[p]!;
      buf[p] = out[i]! + 0.6 * v;
      out[i] = v - 0.6 * buf[p]!;
    }
  }
  return out;
}

/** How long a sound lasts with its room, in seconds. */
export function soundLength(s: Sound): number {
  const dry = Math.max(...s.layers.map((l) => l.at + l.length));
  return dry + 0.02 + (s.room ?? 0) * 0.9;
}

/** The sound's left and right samples, between -1 and 1. */
export function renderSound(s: Sound, rate: number): [Float32Array, Float32Array] {
  const n = Math.ceil(soundLength(s) * rate);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  s.layers.forEach((l, k) => {
    const v = renderLayer(l, rate, 7919 * (k + 1));
    let top = 0;
    for (const x of v) top = Math.max(top, Math.abs(x));
    const gain = (l.gain ?? 1) / (top || 1);
    const angle = ((1 + (l.pan ?? 0)) * Math.PI) / 4;
    const start = Math.floor(l.at * rate);
    for (let i = 0; i < v.length && start + i < n; i++) {
      left[start + i]! += v[i]! * gain * Math.cos(angle);
      right[start + i]! += v[i]! * gain * Math.sin(angle);
    }
  });
  const room = s.room ?? 0;
  if (room > 0) {
    const wetL = reverb(left, rate, 0, room);
    const wetR = reverb(right, rate, 1.3, room);
    const wet = 0.2 + 0.5 * room;
    for (let i = 0; i < n; i++) {
      left[i]! += wet * wetL[i]!;
      right[i]! += wet * wetR[i]!;
    }
  }
  // Even out how loud it is by its loudest 60 ms, and never clip.
  const win = Math.floor(0.06 * rate);
  let sum = 0;
  let loudest = 0;
  let top = 0;
  for (let i = 0; i < n; i++) {
    sum += left[i]! ** 2 + right[i]! ** 2;
    if (i >= win) sum -= left[i - win]! ** 2 + right[i - win]! ** 2;
    loudest = Math.max(loudest, sum);
    top = Math.max(top, Math.abs(left[i]!), Math.abs(right[i]!));
  }
  const gain = Math.min((0.3 * s.level) / Math.sqrt(loudest / (2 * win) || 1), 0.95 / (top || 1));
  const end = Math.floor(0.03 * rate);
  for (let i = 0; i < n; i++) {
    const g = gain * Math.min(1, (n - i) / end);
    left[i]! *= g;
    right[i]! *= g;
  }
  return [left, right];
}
