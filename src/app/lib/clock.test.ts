/**
 * The clock for calls and voice channels. Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { elapsedClock } from "./clock.ts";

test("a clock moves from minutes to hours to days", () => {
  const s = 1000;
  assert.equal(elapsedClock(0), "0:00");
  assert.equal(elapsedClock(-5 * s), "0:00");
  assert.equal(elapsedClock(187 * s), "3:07");
  assert.equal(elapsedClock((59 * 60 + 59) * s), "59:59");
  assert.equal(elapsedClock(117 * 60 * s + 4 * s), "1:57:04");
  assert.equal(elapsedClock((23 * 3600 + 59 * 60 + 59) * s), "23:59:59");
  assert.equal(elapsedClock(24 * 3600 * s), "1d 0h");
  assert.equal(elapsedClock((2 * 86_400 + 3 * 3600 + 120) * s), "2d 3h");
});
