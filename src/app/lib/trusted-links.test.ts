/**
 * Which links open without asking. Run with `pnpm test:ui` (node --test).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { isTrustedIn, siteOf } from "./trusted-links.ts";

test("the website is the link's real host, not what its text says", () => {
  assert.equal(siteOf("https://www.example.com/a?b=c"), "example.com");
  assert.equal(siteOf("https://Example.COM"), "example.com");
  assert.equal(siteOf("https://example.com@evil.test/login"), "evil.test");
  assert.equal(siteOf("https://example.com.evil.test/"), "example.com.evil.test");
  assert.equal(siteOf("javascript:alert(1)"), null);
  assert.equal(siteOf("file:///etc/passwd"), null);
  assert.equal(siteOf("not a link"), null);
});

test("trusting a website trusts only that website", () => {
  const sites = ["example.com"];
  assert.ok(isTrustedIn("https://example.com/page", sites));
  assert.ok(isTrustedIn("http://www.example.com", sites));
  assert.ok(!isTrustedIn("https://mail.example.com", sites));
  assert.ok(!isTrustedIn("https://example.com.evil.test", sites));
  assert.ok(!isTrustedIn("https://notexample.com", sites));
  assert.ok(!isTrustedIn("https://example.com@evil.test", sites));
});
