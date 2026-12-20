/** Who's playing what now, a game at a time. */
import type { GameActivity } from "../core/bindings";

export interface Player<T> {
  who: T;
  game: GameActivity;
}

export interface PlayedGame<T> {
  title: string;
  /** Whoever started first comes first. */
  players: Player<T>[];
}

/** The same game, whatever the capitals; the most played first, then the one going the longest. */
export function playedGames<T>(players: Player<T>[]): PlayedGame<T>[] {
  const games = new Map<string, PlayedGame<T>>();
  for (const p of players) {
    const key = p.game.title.trim().toLowerCase();
    const found = games.get(key);
    if (found) found.players.push(p);
    else games.set(key, { title: p.game.title, players: [p] });
  }
  for (const g of games.values()) g.players.sort((a, b) => a.game.started - b.game.started);
  return [...games.values()].sort((a, b) => b.players.length - a.players.length || a.players[0]!.game.started - b.players[0]!.game.started);
}
