import assert from "node:assert/strict";
import test from "node:test";
import { gameLink, playingTime } from "./game-activity.ts";

test("game invites only open secure web links without credentials", () => {
  assert.equal(gameLink("https://example.org/join?id=2"), "https://example.org/join?id=2");
  for (const bad of ["file:///game", "javascript:alert(1)", "https://", "http://example.org", "https://example.org@other.org", "https://example.org/ "]) {
    assert.equal(gameLink(bad), null);
  }
});

test("elapsed game time is bounded and tolerates clock differences", () => {
  assert.equal(playingTime(100, 100000), "Just started");
  assert.equal(playingTime(100, 3760000), "1 h 1 min");
  assert.equal(playingTime(200, 100000), "");
  assert.equal(playingTime(0, Date.now()), "");
});
