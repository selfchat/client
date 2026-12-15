/**
 * Messages in groups that stay put as a chat grows. Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { GROUP_SIZE, messageGroups, type MessageGroup } from "./message-groups.ts";

type M = { id: string };
const all = Array.from({ length: 500 }, (_, i): M => ({ id: `m${i}` }));
const sizes = (g: MessageGroup<M>[]) => g.map((x) => x.messages.length);

test("every message is in one group, in order", () => {
  const g = messageGroups([], all.slice(0, 120));
  assert.deepEqual(sizes(g), [50, 50, 20]);
  assert.deepEqual(g.flatMap((x) => x.messages), all.slice(0, 120));
  assert.deepEqual(messageGroups([], []), []);
});

test("older messages get groups of their own, and the others stay the same", () => {
  const first = messageGroups([], all.slice(230, 350));
  const more = messageGroups(first, all.slice(100, 350));
  assert.deepEqual(sizes(more), [50, 50, 30, 50, 50, 20]);
  first.forEach((g, i) => assert.equal(more[i + 3], g));
});

test("new messages join the last group until it's full", () => {
  const first = messageGroups([], all.slice(0, 98));
  const next = messageGroups(first, all.slice(0, 101));
  assert.deepEqual(sizes(next), [50, GROUP_SIZE, 1]);
  assert.equal(next[0], first[0]);
  assert.equal(next[1]!.key, first[1]!.key);
});

test("the oldest message dropping off doesn't rename its group", () => {
  const first = messageGroups([], all.slice(0, 100));
  const next = messageGroups(first, all.slice(1, 101));
  assert.deepEqual(next.slice(0, 2).map((g) => g.key), first.map((g) => g.key));
  assert.deepEqual(sizes(next), [49, 50, 1]);
});

test("a sent message keeps its place when it's confirmed", () => {
  const keys = new Map([["real", "local-1"]]);
  const keyOf = (id: string) => keys.get(id) ?? id;
  const first = messageGroups([], [...all.slice(0, 50), { id: "local-1" }], keyOf);
  const next = messageGroups(first, [...all.slice(0, 50), { id: "real" }], keyOf);
  assert.deepEqual(next.map((g) => g.key), first.map((g) => g.key));
});

test("keys are never used twice, even if messages change order", () => {
  const first = messageGroups([], all.slice(0, 100));
  const next = messageGroups(first, [...all.slice(50, 100), ...all.slice(0, 50), all[49]!]);
  assert.equal(new Set(next.map((g) => g.key)).size, next.length);
});
