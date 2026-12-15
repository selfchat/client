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
}

/** The oldest ones drop out past this many. */
const MOST = 100;
/** How often a running game's time is written down. */
const EVERY_MS = 60_000;

/** The list with `running` in it, as of `now`; the same list if nothing worth saving changed. */
export function withRunning(list: KnownGame[], running: DetectedGame[], now: number): KnownGame[] {
  let changed = false;
  const next = [...list];
  for (const g of running) {
    const at = next.findIndex((k) => k.name === g.name);
    const before = next[at];
    if (before && before.last !== null && before.path === g.path && now - before.last < EVERY_MS && (before.icon || !g.icon)) continue;
    const known = { ...before, name: g.name, path: g.path, icon: g.icon ?? before?.icon ?? null, last: now };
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
