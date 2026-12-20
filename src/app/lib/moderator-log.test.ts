import assert from "node:assert/strict";
import { test } from "node:test";
import { logParts, logText } from "./moderator-log.ts";
import type { ModeratorAction } from "../core/bindings";

const say = (action: ModeratorAction, channel?: string) => logText(logParts(action, "Alice", "Bob", channel));

test("people removed, banned and let back in", () => {
  assert.equal(say({ type: "memberRemoved", identity: "b" }), "Alice removed Bob");
  assert.equal(say({ type: "memberBanned", identity: "b" }), "Alice banned Bob");
  assert.equal(say({ type: "memberUnbanned", identity: "b" }), "Alice lifted the ban on Bob");
});

test("a deleted message names its channel only when you can see it", () => {
  const action: ModeratorAction = { type: "messageDeleted", identity: "b", channel: "c" };
  assert.equal(say(action, "general"), "Alice deleted a message from Bob in #general");
  assert.equal(say(action), "Alice deleted a message from Bob");
});

test("roles given and taken read as a sentence", () => {
  const given = (added: string[], removed: string[]) => say({ type: "rolesGiven", identity: "b", added, removed });
  assert.equal(given(["Hosts"], []), "Alice gave Bob the role Hosts");
  assert.equal(given([], ["Hosts", "Regulars", "Leads"]), "Alice took the roles Hosts, Regulars and Leads from Bob");
  assert.equal(given(["Hosts"], ["Regulars"]), "Alice gave Bob the role Hosts and took away the role Regulars");
});

test("roles made, changed and deleted, and something newer", () => {
  assert.equal(say({ type: "roleCreated", role: "Hosts" }), "Alice made the role Hosts");
  assert.equal(say({ type: "roleChanged", role: "Hosts" }), "Alice changed the role Hosts");
  assert.equal(say({ type: "roleDeleted", role: "Hosts" }), "Alice deleted the role Hosts");
  assert.equal(say({ type: "unknown" }), "Alice did something this version of selfchat doesn't know");
});
