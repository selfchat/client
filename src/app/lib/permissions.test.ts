/**
 * The permission rules, which must match the protocol's
 * (`selfchat_proto::community::permissions`). Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { EVERYONE, choiceIn, privateChannelRules, permissionsFor, rankOf, withChoice, type RoleRules, type Who } from "./permissions.ts";

const roles: RoleRules[] = [
  { id: "moderators", position: 2, permissions: ["manageMessages", "removeMembers"] },
  { id: "readers", position: 1, permissions: [] },
  { id: EVERYONE, position: 0, permissions: ["viewChannel", "sendMessages", "invite"] },
];
const bob: Who = { identity: "bob", owner: false, roles: [] };
const carol: Who = { identity: "carol", owner: false, roles: ["readers"] };

test("roles add up, and the owner may do everything", () => {
  assert.deepEqual([...permissionsFor(bob, roles)].sort(), ["invite", "sendMessages", "viewChannel"]);
  assert.ok(permissionsFor({ identity: "alice", owner: true, roles: [] }, roles).has("banMembers"));
  const boss = [{ id: "boss", position: 3, permissions: ["manageCommunity" as const] }, ...roles];
  assert.ok(permissionsFor({ identity: "dave", owner: false, roles: ["boss"] }, boss).has("banMembers"));
});

test("voice moderation respects channel rules but the owner's roles never limit them", () => {
  const voiceRoles = [{ id: "host", position: 3, permissions: ["moveOthers" as const] }, ...roles];
  const host = { ...bob, roles: ["host"] };
  const at = { kind: "channel" as const, followsCategory: true, overrides: [], category: [
    { who: { kind: "role" as const, id: "host" }, allow: [], deny: ["moveOthers" as const] },
  ] };
  assert.ok(!permissionsFor(bob, voiceRoles).has("moveOthers"));
  assert.ok(permissionsFor(host, voiceRoles).has("moveOthers"));
  assert.ok(!permissionsFor(host, voiceRoles, at).has("moveOthers"));
  assert.deepEqual(permissionsFor({ ...host, owner: true }, voiceRoles, at), permissionsFor({ ...bob, owner: true }, voiceRoles));
});

test("a new private channel starts with only the chosen roles and community managers", () => {
  const at = { kind: "channel" as const, followsCategory: false, category: null, overrides: privateChannelRules(["readers"]) };
  assert.ok(!permissionsFor(bob, roles, at).has("viewChannel"));
  assert.ok(permissionsFor(carol, roles, at).has("viewChannel"));
  assert.ok(permissionsFor({ ...bob, owner: true }, roles, at).has("viewChannel"));
});

test("a channel only one role can see", () => {
  const overrides = [
    { who: { kind: "role" as const, id: EVERYONE }, allow: [], deny: ["viewChannel" as const] },
    { who: { kind: "role" as const, id: "readers" }, allow: ["viewChannel" as const], deny: [] },
  ];
  const at = { kind: "channel" as const, overrides, followsCategory: false, category: null };
  const forBob = permissionsFor(bob, roles, at);
  assert.ok(!forBob.has("viewChannel") && !forBob.has("sendMessages"), "nothing in a channel you can't see");
  assert.ok(forBob.has("invite"), "but the community-wide ones stay");
  assert.ok(permissionsFor(carol, roles, at).has("sendMessages"));
});

test("a channel that follows its category uses the category's", () => {
  const category = [{ who: { kind: "member" as const, identity: "bob" }, allow: [], deny: ["sendMessages" as const] }];
  const following = { kind: "channel" as const, overrides: [], followsCategory: true, category };
  assert.ok(!permissionsFor(bob, roles, following).has("sendMessages"));
  assert.ok(permissionsFor(bob, roles, { ...following, followsCategory: false }).has("sendMessages"));
});

test("ranks", () => {
  assert.equal(rankOf(bob, roles), 0);
  assert.equal(rankOf(carol, roles), 1);
});

test("choices in an override", () => {
  const o = { who: { kind: "role" as const, id: EVERYONE }, allow: ["viewChannel" as const], deny: [] };
  assert.equal(choiceIn(o, "viewChannel"), "allow");
  const denied = withChoice(o, "viewChannel", "deny");
  assert.equal(choiceIn(denied, "viewChannel"), "deny");
  assert.equal(choiceIn(withChoice(denied, "viewChannel", "follow"), "viewChannel"), "follow");
});
