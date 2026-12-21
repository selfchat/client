import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanOpenedLink, openedLinkKind } from "./opened-links.ts";

test("each kind of link is recognised", () => {
  assert.equal(openedLinkKind("selfchat://add/abc"), "friend");
  assert.equal(openedLinkKind("selfchat://community/abc"), "invite");
  assert.equal(openedLinkKind("selfchat://community-owner/abc"), "owner");
  assert.equal(openedLinkKind("selfchat://pair/abc"), "pair");
  assert.equal(openedLinkKind("selfchat://message/a/b?at=1"), "message");
});

test("other links and empty ones are left alone", () => {
  assert.equal(openedLinkKind("selfchat://help/abc"), null);
  assert.equal(openedLinkKind("selfchat://add/"), null);
  assert.equal(openedLinkKind("https://example.com"), null);
  assert.equal(openedLinkKind(""), null);
});

test("what browsers do to links is undone", () => {
  assert.equal(cleanOpenedLink("SELFCHAT://add/abc/"), "selfchat://add/abc");
  assert.equal(cleanOpenedLink("selfchat:/add/abc"), "selfchat://add/abc");
  assert.equal(openedLinkKind("selfchat:/community/abc"), "invite");
});
