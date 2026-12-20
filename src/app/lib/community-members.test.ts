import assert from "node:assert/strict";
import test from "node:test";
import { memberGroups } from "./community-members.ts";
import { channelNotify, shouldNotify } from "./community-prefs.ts";

test("a member appears once under their highest listed role, then online or offline", () => {
  const roles = ["owner", "hidden", "readers", "helpers"].map((id) => ({
    id, name: id, owner: id === "owner", listed: id !== "hidden",
  }));
  const members = Array.from({ length: 500 }, (_, i) => ({
    id: i, owner: i === 0, status: i === 1 ? "offline" as const : "online" as const,
    roles: i < 3 ? ["helpers", "hidden", "readers"] : [],
  }));
  const groups = memberGroups({ members, roles });
  assert.deepEqual(groups.map((g) => [g.key, g.members.length]), [["owner", 1], ["readers", 1], ["online", 497], ["offline", 1]]);
  assert.equal(new Set(groups.flatMap((g) => g.members)).size, 500);
});

test("community notification choices also apply when someone mentions you", () => {
  for (const mentioned of [false, true]) {
    assert.equal(shouldNotify(undefined, mentioned), true);
    assert.equal(shouldNotify("all", mentioned), true);
    assert.equal(shouldNotify("mentions", mentioned), mentioned);
    assert.equal(shouldNotify("nothing", mentioned), false);
  }
});

test("a channel follows its community until you choose for it", () => {
  const prefs = { notifications: "mentions" as const, channels: { trips: { notifications: "all" as const }, general: { muted: true } } };
  assert.equal(channelNotify(prefs, "trips"), "all");
  assert.equal(channelNotify(prefs, "general"), "mentions");
  assert.equal(channelNotify(undefined, "general"), "all");
});
