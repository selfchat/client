import { test } from "node:test";
import assert from "node:assert/strict";
import { swipeDirection, swipeFinishes } from "./swipe.ts";

test("a swipe needs a clear direction", () => {
  assert.equal(swipeDirection(4, 3), null);
  assert.equal(swipeDirection(20, 4), "right");
  assert.equal(swipeDirection(-20, 4), "left");
  assert.equal(swipeDirection(3, 30), "vertical");
  assert.equal(swipeDirection(20, 18), "vertical", "a slanted scroll");
});

test("letting go finishes a long swipe or a flick, not one going back", () => {
  assert.equal(swipeFinishes(200, 0, 360), true);
  assert.equal(swipeFinishes(100, 0, 360), false);
  assert.equal(swipeFinishes(40, 0.8, 360), true);
  assert.equal(swipeFinishes(12, 2, 360), false, "too short to mean it");
  assert.equal(swipeFinishes(250, -0.8, 360), false, "flicked back");
});
