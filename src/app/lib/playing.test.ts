import assert from "node:assert/strict";
import test from "node:test";
import { gameColor, gameLetters } from "./game-look.ts";
import { playedGames } from "./playing.ts";

const plays = (who: string, title: string, started: number) => ({ who, game: { title, details: "", join: "", started } });

test("people in the same game share a card, the busiest game first", () => {
  const games = playedGames([plays("Alice", "Chess", 50), plays("Bob", "Cards", 90), plays("Carol", "cards", 20), plays("Dave", "Golf", 10)]);
  assert.deepEqual(games.map((g) => [g.title, g.players.map((p) => p.who)]), [["Cards", ["Carol", "Bob"]], ["Golf", ["Dave"]], ["Chess", ["Alice"]]]);
});

test("nobody playing is no games", () => assert.deepEqual(playedGames([]), []));

test("a game keeps its colour whatever the capitals", () => {
  assert.equal(gameColor("Space Trader"), gameColor(" space trader"));
  assert.match(gameColor(""), /^#[0-9a-f]{6}$/);
});

test("a game's letters", () => {
  assert.equal(gameLetters("Space Trader"), "ST");
  assert.equal(gameLetters("Chess"), "C");
  assert.equal(gameLetters("Kart Cup 4"), "K4");
  assert.equal(gameLetters("The Sims: Beach"), "TS");
  assert.equal(gameLetters("™"), "?");
});
