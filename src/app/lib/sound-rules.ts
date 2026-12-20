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
  ring: "calls",
  ringback: "calls",
  callConnected: "calls",
  callEnded: "calls",
  noAnswer: "calls",
  declined: "calls",
  dropped: "calls",
  reconnected: "calls",
  missedCall: "calls",
  // Group calls and voice channels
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
  // Screen sharing
  shareStarted: "calls",
  shareStopped: "calls",
} as const satisfies Record<string, SoundKind>;

export type SoundName = keyof typeof SOUND_KINDS;

/** Ringing and ringback play at the ringing volume; everything else at the main one. */
export const RINGING: readonly SoundName[] = ["ring", "ringback"];

/** The same sound won't play again within this long. */
export const MIN_GAP_MS = 1200;

/** Push to talk ticks answer your own key, so each press has its own. */
const SHORT_GAP_MS: Partial<Record<SoundName, number>> = { pttOn: 60, pttOff: 60 };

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
  /** You're in a game and chose quiet while playing. */
  quiet?: boolean;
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
    // A missed call is a notification: quiet, like a message.
    if (name === "missedCall") return false;
    if (RINGING.includes(name) && name !== "ringback" && !s.ringOnDnd) return false;
  }
  // In a game: messages wait, and calls still ring.
  if (ctx.quiet && (SOUND_KINDS[name] === "messages" || name === "missedCall")) return false;
  // A muted chat is quiet, except when you're mentioned.
  if (ctx.muted && SOUND_KINDS[name] === "messages" && !ctx.mention) return false;
  // A burst makes one sound.
  if (ctx.now - (ctx.lastPlayed?.[name] ?? -Infinity) < (SHORT_GAP_MS[name] ?? MIN_GAP_MS)) return false;
  return true;
}

/** The sound for a new message: a mention's, or the usual one. */
export function messageSound(mention: boolean): SoundName {
  return mention ? "mention" : "message";
}

/** With more people than this in a call, others coming and going are quiet. */
export const CROWD = 10;

/** A call as it stood, as far as its sounds care. */
export interface CallMoment {
  id: string;
  state: string;
  outgoing: boolean;
  microphone: boolean;
  deafened?: boolean;
  reconnecting: boolean;
  /** You're sharing your screen. */
  screen?: boolean;
  /** Everyone else in it. */
  people: readonly { identity: string; screen?: boolean }[];
}

export interface CallSoundContext {
  /** Why the call that ended did, if it was in a way of its own. */
  trouble?: CallTrouble;
  /** A group call or a voice channel: people come and go, you join and leave. */
  room: (call: CallMoment) => boolean;
  /** Who's in the call has had a moment to arrive, so changes are news. */
  settled: boolean;
}

/**
 * The sounds for what just changed about the call on this device: `was` is
 * how it stood, `now` how it stands. Ringing is a loop of its own.
 */
export function callSounds(was: CallMoment | null, now: CallMoment | null, ctx: CallSoundContext): SoundName[] {
  if (was && now && was.id === now.id) {
    if (was.state !== "active") {
      if (now.state !== "active") return [];
      return [ctx.room(now) ? "youJoin" : "callConnected"];
    }
    const out: SoundName[] = [];
    if (was.reconnecting && !now.reconnecting) out.push("reconnected");
    if (!!was.deafened !== !!now.deafened) out.push(now.deafened ? "deafen" : "undeafen");
    else if (!now.deafened && was.microphone !== now.microphone) out.push(now.microphone ? "unmute" : "mute");
    // Someone starting or stopping sharing their screen, you included. Who
    // was already sharing comes a moment after you join or reconnect: not news.
    const sharing = (m: CallMoment) => new Set(m.people.filter((p) => p.screen).map((p) => p.identity));
    const sharedBefore = sharing(was);
    const sharedNow = sharing(now);
    const news = ctx.settled && !was.reconnecting && !now.reconnecting;
    if ((!was.screen && now.screen) || (news && [...sharedNow].some((id) => !sharedBefore.has(id)))) out.push("shareStarted");
    else if ((was.screen && !now.screen) || (news && [...sharedBefore].some((id) => !sharedNow.has(id) && now.people.some((p) => p.identity === id)))) out.push("shareStopped");
    if (ctx.room(now) && news && now.people.length + 1 <= CROWD) {
      const before = new Set(was.people.map((p) => p.identity));
      const after = new Set(now.people.map((p) => p.identity));
      if ([...after].some((id) => !before.has(id))) out.push("join");
      if ([...before].some((id) => !after.has(id))) out.push("leave");
    }
    return out;
  }
  const out: SoundName[] = [];
  // A call ended (or another took its place).
  if (was) {
    const end = callEndSound(was, ctx.trouble);
    if (end) out.push(end === "callEnded" && ctx.room(was) ? "youLeave" : end);
  }
  // One you're in at once: a voice channel.
  if (now && now.state === "active" && ctx.room(now)) out.push("youJoin");
  return out;
}

/** Why a call ended when it wasn't a plain hang-up or ringing out (the core's `CallTrouble`). */
export type CallTrouble = "declined" | "busy" | "dropped";

/**
 * The sound for a call that has just ended on this device, or null for
 * none. `was` is how it stood: you only hear Ended for a call that was
 * talking, and No answer or Declined for a call you were ringing. A
 * ringing call someone else gave up on is a missed call, which comes with
 * its own notification instead.
 */
export function callEndSound(was: { state: string; outgoing: boolean }, trouble?: CallTrouble): SoundName | null {
  if (was.state === "active") return trouble === "dropped" ? "dropped" : "callEnded";
  if (!was.outgoing) return null;
  return trouble === "declined" || trouble === "busy" ? "declined" : "noAnswer";
}
