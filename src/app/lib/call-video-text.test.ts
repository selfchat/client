/**
 * What the small call bar says about screens and cameras. Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { callVideoText } from "./call-video-text.ts";

const p = (name: string, camera = false, screen = false) => ({ name, camera, screen });

test("nothing on, nothing said", () => {
  assert.equal(callVideoText([p("Bob")], false), null);
  assert.equal(callVideoText([], false), null);
});

test("one person's screen and camera", () => {
  assert.equal(callVideoText([p("Bob", false, true)], false), "Bob is sharing their screen");
  assert.equal(callVideoText([p("Bob", true)], false), "Bob's camera is on");
  assert.equal(callVideoText([p("Bob", true, true)], false), "Bob is sharing their screen, with their camera on");
});

test("several people", () => {
  assert.equal(callVideoText([p("Bob", false, true), p("Carol", false, true)], false), "Bob and Carol are sharing their screens");
  assert.equal(callVideoText([p("Bob", true), p("Carol", true), p("Dave", true)], false), "Bob, Carol and Dave have their cameras on");
  assert.equal(
    callVideoText([p("Bob", true), p("Carol", true), p("Dave", true), p("Erin", true), p("Frank")], false),
    "Bob, Carol and 2 others have their cameras on",
  );
});

test("your own camera", () => {
  assert.equal(callVideoText([], true), "Your camera is on");
  assert.equal(callVideoText([p("Bob", true)], true), "Bob's camera is on, your camera is on");
});
