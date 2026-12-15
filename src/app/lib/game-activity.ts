/** Only a web link, never a command or a local application address. */
export function gameLink(value: string): string | null {
  if (!value.startsWith("https://") || /[\s\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password && url.href.length <= 512 ? url.href : null;
  } catch {
    return null;
  }
}

export function playingTime(started: number, now: number): string {
  const minutes = Math.floor((now / 1000 - started) / 60);
  if (!Number.isSafeInteger(minutes) || minutes < 0 || minutes > 10080) return "";
  if (minutes < 1) return "Just started";
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** Keep the current game while it runs. Never move an invite to another game. */
export function detectedGame(names: string[], previous: string | null): string | null {
  if (previous && names.includes(previous)) return previous;
  return names.length === 1 ? names[0]! : null;
}
