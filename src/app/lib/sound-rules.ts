/**
 * Which sounds there are and when one may play. Kept apart from the Web
 * Audio code (`core/sounds.ts`) so the rules can be tested with node.
 */

/** Messages or calls: settings and Do not disturb treat them apart. */
export type SoundKind = "messages" | "calls";

export const SOUND_KINDS = {
  // Messages
  message: "messages",
  sent: "messages",
  mention: "messages",
  reading: "messages",
  notSent: "messages",
  // Calls
  ringChime: "calls",
  ringBells: "calls",
  ringPulse: "calls",
  ringback: "calls",
  callConnected: "calls",
  callEnded: "calls",
  noAnswer: "calls",
  declined: "calls",
  dropped: "calls",
  reconnected: "calls",
  missedCall: "calls",
  // Group calls and voice rooms
  youJoin: "calls",
  youLeave: "calls",
  join: "calls",
  leave: "calls",
  mute: "calls",
  unmute: "calls",
  deafen: "calls",
  undeafen: "calls",
  pttOn: "calls",
  pttOff: "calls",
} as const satisfies Record<string, SoundKind>;

export type SoundName = keyof typeof SOUND_KINDS;

/** Ringing patterns you can pick (Settings › Sounds › Ringtone), by setting value. */
export const RINGTONES = { chime: "ringChime", bells: "ringBells", pulse: "ringPulse" } as const satisfies Record<string, SoundName>;
export type Ringtone = keyof typeof RINGTONES;

/** Ringing and ringback play at the ringing volume; everything else at the main one. */
export const RINGING: readonly SoundName[] = ["ringChime", "ringBells", "ringPulse", "ringback"];

/** The same sound won't play again within this long. */
export const MIN_GAP_MS = 1200;

export interface SoundSettings {
  status: string;
  statusUntil: number | null;
  soundMessages: boolean;
  soundSent: boolean;
  soundsOff: string[];
  ringOnDnd: boolean;
}

export interface PlayContext {
  now: number;
  settings: SoundSettings;
  /** The chat it's for is muted. */
  muted?: boolean;
  /** You're @-mentioned. */
  mention?: boolean;
  /** When each sound last played. */
  lastPlayed?: Partial<Record<SoundName, number>>;
}

export function isDnd(s: SoundSettings, now: number): boolean {
  return s.status === "doNotDisturb" && (s.statusUntil == null || s.statusUntil > now);
}

/** Whether a sound may play now. */
export function shouldPlay(name: SoundName, ctx: PlayContext): boolean {
  const s = ctx.settings;
  // Your switches.
  if (name === "message" ? !s.soundMessages : s.soundsOff.includes(name)) return false;
  if (name === "sent" && !s.soundSent) return false;
  // Do not disturb: no message sounds, and a call rings only if you chose
  // that. Sounds of a call you're in still play: you're on it.
  if (isDnd(s, ctx.now)) {
    if (SOUND_KINDS[name] === "messages") return false;
    if (RINGING.includes(name) && name !== "ringback" && !s.ringOnDnd) return false;
  }
  // A muted chat is quiet, except when you're mentioned.
  if (ctx.muted && SOUND_KINDS[name] === "messages" && !ctx.mention) return false;
  // A burst makes one sound.
  if (ctx.now - (ctx.lastPlayed?.[name] ?? -Infinity) < MIN_GAP_MS) return false;
  return true;
}

/** The sound for a new message: a mention's, or the usual one. */
export function messageSound(mention: boolean): SoundName {
  return mention ? "mention" : "message";
}
