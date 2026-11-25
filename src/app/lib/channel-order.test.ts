import assert from "node:assert/strict";
import { test } from "node:test";
import { categoryStep, moveCategory, moveChannel, placeOf, stepOf, type Layout } from "./channel-order.ts";

const layout = (): Layout => ({
  loose: ["welcome"],
  categories: [
    { id: "general", channels: ["a", "b", "c"] },
    { id: "empty", channels: [] },
    { id: "voice", channels: ["lounge"] },
  ],
});

test("moves a channel within its category", () => {
  const next = moveChannel(layout(), "a", { category: "general", index: 2 });
  assert.deepEqual(next.categories[0]!.channels, ["b", "c", "a"]);
  assert.deepEqual(moveChannel(layout(), "c", { category: "general", index: 0 }).categories[0]!.channels, ["c", "a", "b"]);
});

test("moves a channel into another category at a position", () => {
  const next = moveChannel(layout(), "b", { category: "voice", index: 0 });
  assert.deepEqual(next.categories[0]!.channels, ["a", "c"]);
  assert.deepEqual(next.categories[2]!.channels, ["b", "lounge"]);
});

test("moves a channel into an empty category", () => {
  const next = moveChannel(layout(), "c", { category: "empty", index: 0 });
  assert.deepEqual(next.categories[1]!.channels, ["c"]);
  assert.deepEqual(next.categories[0]!.channels, ["a", "b"]);
});

test("moves a channel out of every category and back", () => {
  const out = moveChannel(layout(), "a", { category: null, index: 0 });
  assert.deepEqual(out.loose, ["a", "welcome"]);
  assert.deepEqual(out.categories[0]!.channels, ["b", "c"]);
  const back = moveChannel(out, "welcome", { category: "general", index: 1 });
  assert.deepEqual(back.loose, ["a"]);
  assert.deepEqual(back.categories[0]!.channels, ["b", "welcome", "c"]);
});

test("reorders the loose list", () => {
  const two: Layout = { loose: ["x", "y", "z"], categories: [] };
  assert.deepEqual(moveChannel(two, "x", { category: null, index: 2 }).loose, ["y", "z", "x"]);
});

test("clamps the position and keeps every channel exactly once", () => {
  const next = moveChannel(layout(), "a", { category: "voice", index: 99 });
  assert.deepEqual(next.categories[2]!.channels, ["lounge", "a"]);
  const all = [...next.loose, ...next.categories.flatMap((k) => k.channels)].sort();
  assert.deepEqual(all, ["a", "b", "c", "lounge", "welcome"]);
});

test("leaves the layout alone for an unknown channel or category", () => {
  const start = layout();
  assert.equal(moveChannel(start, "nope", { category: "general", index: 0 }), start);
  assert.equal(moveChannel(start, "a", { category: "nope", index: 0 }), start);
  assert.deepEqual(start, layout());
});

test("keeps the other fields of a category", () => {
  const rich = { loose: [], categories: [{ id: "k", name: "K", folded: true, channels: ["a", "b"] }] };
  const next = moveChannel(rich, "a", { category: "k", index: 1 });
  assert.equal(next.categories[0]!.name, "K");
  assert.equal(next.categories[0]!.folded, true);
  assert.deepEqual(next.categories[0]!.channels, ["b", "a"]);
});

test("moves a category with its channels", () => {
  const next = moveCategory(layout(), "voice", 0);
  assert.deepEqual(next.categories.map((k) => k.id), ["voice", "general", "empty"]);
  assert.deepEqual(next.categories[0]!.channels, ["lounge"]);
  assert.deepEqual(moveCategory(layout(), "general", 2).categories.map((k) => k.id), ["empty", "voice", "general"]);
  assert.deepEqual(moveCategory(layout(), "general", 0).categories.map((k) => k.id), ["general", "empty", "voice"]);
});

test("steps up and down inside a list, and stops at the ends", () => {
  assert.deepEqual(stepOf(layout(), "b", -1), { category: "general", index: 0 });
  assert.deepEqual(stepOf(layout(), "b", 1), { category: "general", index: 2 });
  assert.equal(stepOf(layout(), "a", -1), null);
  assert.equal(stepOf(layout(), "c", 1), null);
  assert.equal(stepOf(layout(), "welcome", 1), null);
  assert.equal(categoryStep(layout(), "general", -1), null);
  assert.equal(categoryStep(layout(), "general", 1), 1);
  assert.equal(categoryStep(layout(), "voice", 1), null);
});

test("finds where a channel is", () => {
  assert.deepEqual(placeOf(layout(), "welcome"), { category: null, index: 0 });
  assert.deepEqual(placeOf(layout(), "lounge"), { category: "voice", index: 0 });
  assert.equal(placeOf(layout(), "nope"), null);
});
