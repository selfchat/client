/**
 * Your games in Settings › Games: those found on this computer and those you
 * added, with when each was last running. Kept on this computer only.
 */
import type { DetectedGame } from "./game-activity.ts";

export interface KnownGame {
  name: string;
  path: string;
  icon: string | null;
  /** When it was last seen running (ms); null for one you added that hasn't run since. */
  last: number | null;
  /** Turned off: treated as if it weren't running. */
  off?: boolean;
  /** You added it yourself, rather than selfchat finding it. */
  added?: boolean;
  /** Seconds it ran while selfchat was open: in all, and on each of the last days you played (`dayKey`). */
  played?: number;
  days?: Record<string, number>;
}

/** The oldest ones drop out past this many. */
const MOST = 100;
/** How often a running game's time is written down. */
const EVERY_MS = 60_000;
/** Seen longer ago than this, it was closed (or the computer slept) in between: that time doesn't count. */
const SAME_SITTING_MS = 3 * EVERY_MS;
/** A week to look back on. */
const DAYS = 7;

const pad = (n: number) => String(n).padStart(2, "0");
/** The day `ms` is in, where you are: "2026-06-15". */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The last seven days, today last. */
export function lastDays(now: number): string[] {
  const d = new Date(now);
  return Array.from({ length: DAYS }, (_, i) => dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - (DAYS - 1 - i), 12).getTime()));
}

/** Its play time with the time since it was last seen added. */
function addTime(g: KnownGame | undefined, now: number): Pick<KnownGame, "played" | "days"> {
  if (!g) return {};
  const since = g.last === null || g.off ? 0 : now - g.last;
  if (since <= 0 || since > SAME_SITTING_MS) return {};
  const seconds = Math.round(since / 1000);
  const today = dayKey(now);
  const week = lastDays(now);
  const days = Object.fromEntries(Object.entries(g.days ?? {}).filter(([day]) => week.includes(day)));
  days[today] = (days[today] ?? 0) + seconds;
  return { played: (g.played ?? 0) + seconds, days };
}

/** Seconds played on each of the last seven days, today last, over all of `games`. */
export function weekOf(games: KnownGame[], now: number): { day: string; seconds: number }[] {
  return lastDays(now).map((day) => ({ day, seconds: games.reduce((n, g) => n + (g.days?.[day] ?? 0), 0) }));
}

/** "45 min", "3 h 5 min", "120 h". */
export function playTime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours >= 100 || minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} min`;
}

/** The list with `running` in it, as of `now`; the same list if nothing worth saving changed. */
export function withRunning(list: KnownGame[], running: DetectedGame[], now: number): KnownGame[] {
  let changed = false;
  const next = [...list];
  for (const g of running) {
    const at = next.findIndex((k) => k.name === g.name);
    const before = next[at];
    if (before && before.last !== null && before.path === g.path && now - before.last < EVERY_MS && (before.icon || !g.icon)) continue;
    const known = { ...before, name: g.name, path: g.path, icon: g.icon ?? before?.icon ?? null, last: now, ...addTime(before, now) };
    if (before) next[at] = known;
    else next.push(known);
    changed = true;
  }
  if (!changed) return list;
  next.sort((a, b) => (b.last ?? Infinity) - (a.last ?? Infinity));
  // One you added or turned off stays, or your choice would be forgotten.
  let room = MOST;
  return next.filter((g) => g.added || g.off || room-- > 0);
}

/** "today", "yesterday", "3 days ago", "2 months ago". */
export function lastPlayed(last: number, now: number): string {
  const day = (ms: number) => {
    const d = new Date(ms);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
  };
  const days = Math.max(0, day(now) - day(last));
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return months === 1 ? "a month ago" : `${months} months ago`;
  return days < 730 ? "a year ago" : `${Math.floor(days / 365)} years ago`;
}
