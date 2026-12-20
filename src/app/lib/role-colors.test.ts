import assert from "node:assert/strict";
import { test } from "node:test";
import { roleColorFrom, roleHex } from "./role-colors.ts";

test("a server's role colour is a ready-made one or a hex colour", () => {
  assert.equal(roleColorFrom("aqua"), "aqua");
  assert.equal(roleColorFrom("#8A5CFF"), "#8a5cff");
  for (const bad of [null, undefined, "", "reddish", "#fff", "url(x)", "gradient:#8a5cff,#ffffff,90"]) assert.equal(roleColorFrom(bad), null, String(bad));
});

test("every role colour has a hex colour for names", () => {
  assert.equal(roleHex("volt"), "#c8f542");
  assert.equal(roleHex("#8a5cff"), "#8a5cff");
});
