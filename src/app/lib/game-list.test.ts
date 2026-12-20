import assert from "node:assert/strict";
import test from "node:test";
import { dayKey, lastPlayed, playTime, weekOf, withRunning, type KnownGame } from "./game-list.ts";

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

test("play time adds up while a game runs, and not while it's closed", () => {
  const start = new Date(2026, 5, 15, 12).getTime();
  let list = withRunning([], [running("Chess")], start);
  assert.equal(list[0]!.played, undefined);
  list = withRunning(list, [running("Chess")], start + 60_000);
  list = withRunning(list, [running("Chess")], start + 130_000);
  assert.equal(list[0]!.played, 130);
  // Closed for an hour: that hour doesn't count.
  list = withRunning(list, [running("Chess")], start + 3_600_000);
  assert.equal(list[0]!.played, 130);
  assert.deepEqual(list[0]!.days, { [dayKey(start)]: 130 });
});

test("a game you turned off isn't timed", () => {
  const list = withRunning([known("Chess", 1000, { off: true })], [running("Chess")], 70_000);
  assert.equal(list[0]!.played, undefined);
});

test("the week adds your games up a day at a time, today last, and older days go", () => {
  const now = new Date(2026, 5, 15, 12).getTime();
  const today = dayKey(now);
  const games = [known("Chess", now - 60_000, { played: 900, days: { [today]: 60, "2026-06-09": 120, "2026-06-01": 600 } }), known("Cards", 1, { days: { [today]: 30 } })];
  const week = weekOf(games, now);
  assert.equal(week.length, 7);
  assert.deepEqual([week[0], week[6]], [{ day: "2026-06-09", seconds: 120 }, { day: today, seconds: 90 }]);
  const next = withRunning(games, [running("Chess")], now)[0]!;
  assert.deepEqual(next.days, { [today]: 120, "2026-06-09": 120 });
  assert.equal(next.played, 960);
});

test("says how long you played", () => {
  assert.equal(playTime(59), "0 min");
  assert.equal(playTime(45 * 60), "45 min");
  assert.equal(playTime(3 * 3600 + 5 * 60), "3 h 5 min");
  assert.equal(playTime(120 * 3600 + 60), "120 h");
});
