/**
 * Addresses of what the app serves itself. Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { schemeUrl } from "./scheme-url.ts";

test("Windows and Android use http://<scheme>.localhost", () => {
  assert.equal(schemeUrl("attachment", "m/a", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"), "http://attachment.localhost/m/a");
  assert.equal(schemeUrl("gif", "x", "Mozilla/5.0 (Linux; Android 15; Pixel 7)"), "http://gif.localhost/x");
});

test("Macs, iPhones and Linux use <scheme>://localhost", () => {
  assert.equal(schemeUrl("attachment", "m/a", "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)"), "attachment://localhost/m/a");
  assert.equal(schemeUrl("localfile", "t", "Mozilla/5.0 (X11; Linux x86_64)"), "localfile://localhost/t");
});
