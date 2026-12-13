import assert from "node:assert/strict";
import test from "node:test";
import { closeTab, suggestions, visit, type TabState } from "./chat-tabs.ts";

const empty: TabState = { active: null, tabs: [], visits: {} };
const first = visit(empty, "/direct/a", false, 10);
const pair = visit(first, "/communities/club/general", true, 20);

test("ordinary navigation replaces only the active unpinned tab", () => {
  assert.equal(visit(first, "/direct/b", false, 20).tabs.length, 1);
  const pinned = { ...first, tabs: [{ path: "/direct/a", pinned: true }] };
  assert.equal(visit(pinned, "/direct/b", false, 20).tabs.length, 2);
  assert.equal(pair.tabs.length, 2);
});

test("opening an existing chat selects it once without adding a duplicate", () => {
  const again = visit(pair, "/direct/a", true, 30);
  assert.equal(again.tabs.length, 2);
  assert.equal(again.active, "/direct/a");
  assert.equal(again.visits["/direct/a"]?.count, 2);
  assert.equal(visit(again, "/direct/a", true, 31), again);
});

test("closing an active tab selects its neighbour, closing the last clears it", () => {
  const remaining = closeTab(pair, pair.active!, false);
  assert.equal(remaining.active, first.active);
  assert.equal(closeTab(remaining, first.active!, false).active, null);
  assert.equal(closeTab(pair, first.active!, false).active, pair.active);
  assert.deepEqual(closeTab(pair, first.active!, true).tabs, first.tabs);
});

test("suggestions use frequency, then recency, and only include available chats", () => {
  const items = Array.from({ length: 9 }, (_, i) => ({ path: String(i), recent: i }));
  const choices = suggestions(items, {
    hidden: { count: 100, last: 1 },
    "0": { count: 3, last: 1 },
    "1": { count: 1, last: 20 },
    "2": { count: 1, last: 30 },
  });
  assert.deepEqual(choices.map((c) => c.path), ["0", "2", "1", "8", "7", "6"]);
});
