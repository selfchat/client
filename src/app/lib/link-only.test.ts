/**
 * A message that's only a link shows its preview alone, and a link to a GIF
 * or a video goes as the file. Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { linkOnly, mediaLink } from "./link-only.ts";

test("a message that's only its link", () => {
  assert.ok(linkOnly("https://example.com/page", "https://example.com/page"));
  assert.ok(linkOnly("  https://example.com/page/ ", "https://example.com/page"));
  assert.ok(!linkOnly("look at this https://example.com/page", "https://example.com/page"));
  assert.ok(!linkOnly("", "https://example.com/page"));
});

test("links to GIFs and video files, on their own", () => {
  assert.equal(mediaLink("https://media.example.com/a/funny.gif"), "https://media.example.com/a/funny.gif");
  assert.equal(mediaLink(" https://example.com/clip.MP4?x=1 "), "https://example.com/clip.MP4?x=1");
  assert.equal(mediaLink("https://example.com/clip.webm"), "https://example.com/clip.webm");
  assert.equal(mediaLink("https://example.com/page"), null);
  assert.equal(mediaLink("https://example.com/photo.png"), null);
  assert.equal(mediaLink("so funny https://example.com/a.gif"), null);
});
