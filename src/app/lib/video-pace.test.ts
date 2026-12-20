/**
 * Even timing for video going out and coming in. Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { MAX_MARGIN_MS, Pace, Playout } from "./video-pace.ts";

/** The frames taken from a source sending `source` a second for a second, at `fps`. */
function taken(source: number, fps: number, wobble = 0) {
  const pace = new Pace();
  const times: number[] = [];
  for (let i = 0; i < source; i++) {
    const at = (i * 1000) / source + (i % 2 ? -wobble : wobble);
    if (pace.take(at, 1000 / fps)) times.push(at);
  }
  const gaps = times.slice(1).map((t, i) => t - times[i]!);
  return { count: times.length, longest: Math.max(...gaps) };
}

test("a fast game is sent at the frame rate chosen, evenly", () => {
  const sixty = taken(144, 60);
  assert.ok(sixty.count >= 59 && sixty.count <= 61, `${sixty.count} frames`);
  assert.ok(sixty.longest < 21, `never more than a frame of the game late: ${sixty.longest} ms`);
  const fast = taken(240, 120);
  assert.ok(fast.count >= 119 && fast.count <= 121, `${fast.count} frames`);
});

test("a source at the frame rate loses nothing, even when its frames wobble", () => {
  assert.equal(taken(60, 60, 2).count, 60);
  assert.equal(taken(30, 30, 3).count, 30);
});

test("after a still moment, the next frame goes at once", () => {
  const pace = new Pace();
  assert.ok(pace.take(0, 16));
  assert.ok(pace.take(2000, 16));
  assert.ok(!pace.take(2005, 16));
  assert.ok(pace.take(2016, 16));
});

test("on a steady connection, frames show as soon as they come", () => {
  const p = new Playout();
  let show = 0;
  for (let i = 0; i < 120; i++) show = p.arrived(i * 16, i * 16 + 40);
  assert.equal(show, 119 * 16 + 40);
  assert.ok(p.delay < 1);
});

test("uneven arrivals are evened out, with a little delay", () => {
  const p = new Playout();
  const shown: number[] = [];
  for (let i = 0; i < 180; i++) {
    // Every third frame comes 20 ms late.
    const late = i % 3 === 0 ? 20 : 0;
    shown.push(p.arrived(i * 16, i * 16 + 40 + late));
  }
  const gaps = shown.slice(120).slice(1).map((t, i) => t - shown[120 + i]!);
  assert.ok(gaps.every((g) => Math.abs(g - 16) < 1), `steady gaps: ${gaps.join(", ")}`);
  assert.ok(p.delay >= 19 && p.delay <= 21, `held back about the unevenness: ${p.delay}`);
});

test("a very uneven connection never holds frames back long", () => {
  const p = new Playout();
  for (let i = 0; i < 120; i++) p.arrived(i * 16, i * 16 + (i % 2 ? 400 : 0));
  assert.equal(p.delay, MAX_MARGIN_MS);
});

test("a sender's clock starting again doesn't hold its frames back", () => {
  const p = new Playout();
  for (let i = 0; i < 60; i++) p.arrived(1_000_000 + i * 16, i * 16);
  // A new capture, with a clock far behind the old one.
  const at = 60 * 16 + 30;
  assert.equal(p.arrived(500, at), at);
});
