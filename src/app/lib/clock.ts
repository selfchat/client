/**
 * How long something has been going, as a clock that grows with it:
 * "3:07", then "1:57:03" past an hour, then "2d 3h" past a day. Kept apart
 * from the app so `pnpm test:ui` can check it.
 */
export function elapsedClock(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(secs / 86_400);
  const h = Math.floor(secs / 3600) % 24;
  const m = Math.floor(secs / 60) % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  if (days > 0) return `${days}d ${h}h`;
  if (h > 0) return `${h}:${two(m)}:${two(secs % 60)}`;
  return `${m}:${two(secs % 60)}`;
}
