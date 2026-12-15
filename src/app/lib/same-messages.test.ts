/**
 * Unchanged messages keep their object as a chat refreshes. Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { sameMessages } from "./same-messages.ts";

const m = (id: string, body = id) => ({ id, body, reactions: [{ emoji: "👍", count: 1 }] });

test("older messages loading at the top leave the others as they were", () => {
  const old = [m("c"), m("d")];
  const list = sameMessages(old, [m("a"), m("b"), m("c"), m("d")]);
  assert.deepEqual(list.map((x) => x.id), ["a", "b", "c", "d"]);
  assert.equal(list[2], old[0]);
  assert.equal(list[3], old[1]);
});

test("only a changed message is new", () => {
  const old = [m("a"), m("b"), m("c")];
  const list = sameMessages(old, [m("a"), m("b", "edited"), m("c")]);
  assert.equal(list[0], old[0]);
  assert.notEqual(list[1], old[1]);
  assert.equal(list[1]!.body, "edited");
  assert.equal(list[2], old[2]);
});

test("nothing changed: the same list; removed or reordered: a new one", () => {
  const old = [m("a"), m("b")];
  assert.equal(sameMessages(old, [m("a"), m("b")]), old);
  assert.deepEqual(sameMessages(old, [m("b")]), [old[1]]);
  assert.deepEqual(sameMessages(old, [m("b"), m("a")]), [old[1], old[0]]);
  assert.equal(sameMessages(undefined, old), old);
});
