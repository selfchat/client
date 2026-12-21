/** Links to posts on X, and when each was posted. Run with `pnpm test:ui`. */
import assert from "node:assert/strict";
import test from "node:test";
import { xPost } from "./x-post.ts";

test("links to a post, and when it was posted", () => {
  for (const link of [
    "https://x.com/alice/status/2134973316179833018?s=46",
    "https://twitter.com/alice/status/2134973316179833018/photo/1",
    "https://mobile.twitter.com/alice/statuses/2134973316179833018",
    "https://x.com/i/web/status/2134973316179833018",
  ]) {
    const post = xPost(link);
    assert.equal(post?.id, "2134973316179833018", link);
    assert.equal(new Date(post!.postedAt!).toISOString(), "2026-12-21T11:24:39.120Z", link);
  }
  assert.deepEqual(xPost("https://x.com/alice/status/20"), { id: "20", postedAt: null }, "too old to tell");
});

test("other links aren't posts", () => {
  for (const link of ["https://x.com/alice", "https://x.com/alice/status/12a", "https://notx.com/alice/status/12", "https://x.com.example.com/a/status/12", "nonsense"]) {
    assert.equal(xPost(link), null, link);
  }
});
