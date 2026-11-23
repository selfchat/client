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
  // A chat's own sound instead of `message` (Notification sound in a chat's menu).
  bell: "messages",
  drop: "messages",
  pluck: "messages",
  glass: "messages",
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

/** Sounds a chat can have instead of the usual message chime. */
export const CHAT_SOUNDS = ["message", "bell", "drop", "pluck", "glass"] as const satisfies readonly SoundName[];
export type ChatSound = (typeof CHAT_SOUNDS)[number];

/** Ringing and ringback play at the ringing volume; everything else at the main one. */
export const RINGING: readonly SoundName[] = ["ringChime", "ringBells", "ringPulse", "ringback"];

/** Sounds a chat's sound stands in for, and that follow the New message switch. */
const MESSAGE_LIKE: readonly SoundName[] = ["message", "bell", "drop", "pluck", "glass"];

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
  if (MESSAGE_LIKE.includes(name) ? !s.soundMessages : s.soundsOff.includes(name)) return false;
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

/** The sound for a new message: a mention's, the chat's own, or the usual chime. */
export function messageSound(chatSound: string | null | undefined, mention: boolean): SoundName {
  if (mention) return "mention";
  return (CHAT_SOUNDS as readonly string[]).includes(chatSound ?? "") ? (chatSound as ChatSound) : "message";
}
