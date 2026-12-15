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

/** A game running on this computer. */
export interface DetectedGame {
  name: string;
  /** Its program, which stays on this computer. */
  path: string;
  /** Its window, to share it; null while it's minimised. */
  window: string | null;
  icon: string | null;
}

/**
 * The game you're playing, of those running (the one used last comes
 * first). A minimised game isn't the one you're playing if another is open;
 * with all of them minimised, the one from before stays.
 */
export function runningGame(games: DetectedGame[], before: DetectedGame | null): DetectedGame | null {
  return games.find((g) => g.window) ?? games.find((g) => g.name === before?.name) ?? games[0] ?? null;
}
