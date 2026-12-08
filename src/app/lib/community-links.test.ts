/**
 * Owner and invite links for communities, as `selfchat-community
 * owner-link` makes them. Run with `pnpm test:ui` (node --test).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { communityLinkKind, inviteLinksIn, inviteOnly, parseOwnerLink, shortServerKey, OWNER_LINK_PREFIX } from "./community-links.ts";

const SERVER = "qM3WxI4kVWr_XyKqE5bARdtWBz6HQmtVeZY3RcTO2p0";

/** A link the way the server makes one: base64url JSON, no padding. */
function link(body: unknown): string {
  const b64 = Buffer.from(JSON.stringify(body)).toString("base64url");
  return OWNER_LINK_PREFIX + b64;
}

test("reads an owner link", () => {
  assert.deepEqual(parseOwnerLink(link({ v: 1, server: SERVER, relay: "https://relay.example.org./", token: "abc" })), {
    server: SERVER,
    relay: "https://relay.example.org./",
  });
  // Without a relay, and with spaces around it from copying.
  assert.deepEqual(parseOwnerLink(`  ${link({ v: 1, server: SERVER, token: "abc" })}\n`), { server: SERVER, relay: null });
});

test("refuses anything that isn't a whole owner link", () => {
  for (const bad of [
    "",
    "selfchat://pair/eyJ2IjoxfQ",
    `${OWNER_LINK_PREFIX}`,
    `${OWNER_LINK_PREFIX}not base64!`,
    `${OWNER_LINK_PREFIX}${Buffer.from("not json").toString("base64url")}`,
    link({ v: 2, server: SERVER, token: "abc" }),
    link({ v: 1, server: "short", token: "abc" }),
    link({ v: 1, server: SERVER, token: "" }),
    link({ v: 1, server: SERVER }),
    link([1, 2, 3]),
  ]) {
    assert.equal(parseOwnerLink(bad), null, bad);
  }
});

test("tells owner links, invites and other text apart", () => {
  assert.equal(communityLinkKind("  "), "empty");
  assert.equal(communityLinkKind(link({ v: 1, server: SERVER, token: "abc" })), "owner");
  assert.equal(communityLinkKind("selfchat://community/book-club?server=x"), "invite");
  assert.equal(communityLinkKind("selfchat://community/"), "other");
  assert.equal(communityLinkKind("selfchat://add/abc"), "other");
  assert.equal(communityLinkKind("hello"), "other");
});

test("short server keys keep both ends", () => {
  assert.equal(shortServerKey(SERVER), "qM3WxI…cTO2p0");
  assert.equal(shortServerKey("abc"), "abc");
});

test("finds invite links in a message", () => {
  const invite = "selfchat://community/eyJ2IjoxfQ";
  assert.deepEqual(inviteLinksIn(`Join us: ${invite}. See you there`), [invite]);
  assert.deepEqual(inviteLinksIn(`${invite} and again ${invite}`), [invite]);
  assert.deepEqual(inviteLinksIn("selfchat://community-owner/eyJ2IjoxfQ"), [], "an owner link isn't an invite");
  assert.deepEqual(inviteLinksIn("nothing here"), []);
  assert.equal(inviteOnly(`  ${invite} `), true);
  assert.equal(inviteOnly(`Join: ${invite}`), false);
});
