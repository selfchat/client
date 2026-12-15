import assert from "node:assert/strict";
import test from "node:test";
import { lastPlayed, withRunning, type KnownGame } from "./game-list.ts";

const running = (name: string, icon: string | null = null) => ({ name, path: `C:/${name}.exe`, window: null, icon });
const known = (name: string, last: number | null, more: Partial<KnownGame> = {}): KnownGame => ({ name, path: `C:/${name}.exe`, icon: null, last, ...more });
const DAY = 86_400_000;

test("a running game joins the list, the last played first", () => {
  const list = withRunning([known("Chess", 1000)], [running("Cards")], 5000);
  assert.deepEqual(list.map((g) => g.name), ["Cards", "Chess"]);
  assert.equal(list[0]!.last, 5000);
});

test("a running game is written down once a minute, not on every look", () => {
  const list = [known("Chess", 1000)];
  assert.equal(withRunning(list, [running("Chess")], 30_000), list);
  assert.equal(withRunning(list, [running("Chess")], 90_000)[0]!.last, 90_000);
});

test("seeing a game again keeps your choices about it", () => {
  const list = withRunning([known("Chess", null, { off: true, added: true })], [running("Chess")], 5000);
  assert.deepEqual(list, [known("Chess", 5000, { off: true, added: true })]);
});

test("a long list drops the oldest, never one you added or turned off", () => {
  const many = Array.from({ length: 100 }, (_, i) => known(`Game ${i}`, 1000 + i));
  const list = withRunning([...many, known("Old", 1, { off: true }), known("Mine", 2, { added: true })], [running("New")], 999_999);
  const names = list.map((g) => g.name);
  assert.ok(names.includes("Old") && names.includes("Mine") && names.includes("New"));
  assert.ok(!names.includes("Game 0"));
});

test("says when a game was last played", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  assert.equal(lastPlayed(now - 1000, now), "today");
  assert.equal(lastPlayed(new Date(2026, 5, 14, 23).getTime(), now), "yesterday");
  assert.equal(lastPlayed(now - 5 * DAY, now), "5 days ago");
  assert.equal(lastPlayed(now - 40 * DAY, now), "a month ago");
  assert.equal(lastPlayed(now - 100 * DAY, now), "3 months ago");
  assert.equal(lastPlayed(now - 400 * DAY, now), "a year ago");
  assert.equal(lastPlayed(now - 1200 * DAY, now), "3 years ago");
});
