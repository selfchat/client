/**
 * Telling a game or video from still things on a shared screen.
 * Run with `pnpm test:ui` (node --test).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { busyness, seemsMotion } from "./screen-motion.ts";

const still = 0.03;
const busy = 0.9;

test("busyness is the changes' bits over the bitrate", () => {
  assert.equal(busyness(125_000, 1_000_000), 1);
  assert.equal(busyness(0, 1_000_000), 0);
  assert.equal(busyness(10, 0), 0);
});

test("a still desktop stays sharp text", () => {
  assert.equal(seemsMotion(false, Array(20).fill(still)), false);
});

test("a game starting turns to motion after a few busy seconds", () => {
  assert.equal(seemsMotion(false, [still, busy, busy]), false);
  assert.equal(seemsMotion(false, [still, busy, busy, busy]), true);
});

test("a moment of scrolling doesn't count", () => {
  assert.equal(seemsMotion(false, [busy, busy, still, busy, busy]), false);
});

test("a game keeps motion through a quiet moment, like a menu or loading screen", () => {
  assert.equal(seemsMotion(true, [busy, ...Array(9).fill(still)]), true);
  assert.equal(seemsMotion(true, [busy, ...Array(9).fill(still), busy]), true);
});

test("back to sharp text after a long still stretch", () => {
  assert.equal(seemsMotion(true, [busy, ...Array(10).fill(still)]), false);
});

test("too little history changes nothing", () => {
  assert.equal(seemsMotion(false, [busy, busy]), false);
  assert.equal(seemsMotion(true, [still, still]), true);
});
