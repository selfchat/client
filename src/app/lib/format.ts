const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const full = new Intl.DateTimeFormat(undefined, { dateStyle: "long" });

function sameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "14:05" today, "Yesterday", or "12 Nov". */
export function shortTime(ms: number) {
  const d = new Date(ms);
  const now = new Date();
  if (sameDay(d, now)) return time.format(d);
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return "Yesterday";
  return day.format(d);
}

/** "Today 14:05", "Yesterday 09:30" or "12 Nov 18:00". */
export function dateTime(ms: number) {
  const d = new Date(ms);
  const now = new Date();
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  const when = sameDay(d, now) ? "Today" : sameDay(d, y) ? "Yesterday" : day.format(d);
  return `${when} ${time.format(d)}`;
}

export function clockTime(ms: number) {
  return time.format(new Date(ms));
}

export function longDate(ms: number) {
  return full.format(new Date(ms));
}

/** Day separators in a chat: "Today", "Yesterday" or the date. */
export function dayLabel(ms: number) {
  const d = new Date(ms);
  const now = new Date();
  if (sameDay(d, now)) return "Today";
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return "Yesterday";
  return full.format(d);
}

export function isSameDay(a: number, b: number) {
  return sameDay(new Date(a), new Date(b));
}

/** What the waiting list is called: friend requests, group invites, or both. */
export function requestsLabel(requests: number, invites: number) {
  const n = requests + invites;
  if (invites === 0) return `${n} friend request${n === 1 ? "" : "s"}`;
  if (requests === 0) return `${n} group invite${n === 1 ? "" : "s"}`;
  return `${n} requests`;
}
