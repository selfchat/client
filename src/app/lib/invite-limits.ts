/**
 * How long a community invite works and how many people can use it: the
 * choices in Invite people, and the words that say what an invite allows.
 */

/** Expires choices, in seconds from now; `null` never expires. */
export const EXPIRES_CHOICES = [
  { value: "1800", label: "30 minutes", seconds: 30 * 60 },
  { value: "3600", label: "1 hour", seconds: 60 * 60 },
  { value: "86400", label: "1 day", seconds: 24 * 60 * 60 },
  { value: "604800", label: "7 days", seconds: 7 * 24 * 60 * 60 },
  { value: "never", label: "Never", seconds: null },
] as const;

export type ExpiresChoice = (typeof EXPIRES_CHOICES)[number]["value"];
export const DEFAULT_EXPIRES: ExpiresChoice = "604800";

/** Max uses choices; "none" has no limit. */
export const MAX_USES_CHOICES = [
  { value: "none", label: "No limit", uses: null },
  { value: "1", label: "1", uses: 1 },
  { value: "5", label: "5", uses: 5 },
  { value: "10", label: "10", uses: 10 },
  { value: "25", label: "25", uses: 25 },
  { value: "100", label: "100", uses: 100 },
] as const;

export type MaxUsesChoice = (typeof MAX_USES_CHOICES)[number]["value"];
export const DEFAULT_MAX_USES: MaxUsesChoice = "none";

/** When an invite made now with this choice stops working, in seconds since the epoch. */
export function expiresAt(choice: ExpiresChoice, nowMs: number): number | null {
  const seconds = EXPIRES_CHOICES.find((c) => c.value === choice)?.seconds ?? null;
  return seconds === null ? null : Math.floor(nowMs / 1000) + seconds;
}

export function maxUses(choice: MaxUsesChoice): number | null {
  return MAX_USES_CHOICES.find((c) => c.value === choice)?.uses ?? null;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function hm(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** A time soon after now, in words: "today 14:00", "tomorrow 09:30", "Friday 14:00" or "12 March 14:00". */
export function whenText(atSeconds: number, nowMs: number): string {
  const at = new Date(atSeconds * 1000);
  const now = new Date(nowMs);
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(at) - day(now)) / 86_400_000);
  if (days === 0) return `today ${hm(at)}`;
  if (days === 1) return `tomorrow ${hm(at)}`;
  if (days > 1 && days < 7) return `${WEEKDAYS[at.getDay()]} ${hm(at)}`;
  return `${at.getDate()} ${at.toLocaleString("en", { month: "long" })} ${hm(at)}`;
}

/** What an invite still allows: "Works until Friday 14:00, for 5 more people." */
export function inviteSummary(
  invite: { uses: number; maxUses: number | null; expiresAt: number | null },
  nowMs: number,
): string {
  const left = invite.maxUses === null ? null : Math.max(0, invite.maxUses - invite.uses);
  const people = left === null ? null : left === 1 ? "1 more person" : `${left} more people`;
  if (invite.expiresAt === null) return people ? `Works for ${people}.` : "Works until you turn it off.";
  const until = `Works until ${whenText(invite.expiresAt, nowMs)}`;
  return people ? `${until}, for ${people}.` : `${until}.`;
}

/** How many times an invite was used, for the list of invites: "3 uses", "3 of 10 uses". */
export function usesText(invite: { uses: number; maxUses: number | null }): string {
  const n = invite.uses === 1 ? "1 use" : `${invite.uses} uses`;
  return invite.maxUses === null ? n : `${invite.uses} of ${invite.maxUses} uses`;
}
