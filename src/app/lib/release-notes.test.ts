import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error: a plain script, without types.
import { joinNotes, tagsIn } from "../../../scripts/release-notes.mjs";

const TAGS = ["v0.9.0", "v0.10.0", "v0.22.0", "v0.22.1", "v0.22.2", "v0.23.0", "v0.23.1"];

test("a release covers every tag since the last published one, newest first", () => {
  assert.deepEqual(tagsIn("v0.23.1", TAGS, ["v0.22.0", "v0.22.1"]), ["v0.23.1", "v0.23.0", "v0.22.2"]);
  // Building it again after it was published covers the same tags.
  assert.deepEqual(tagsIn("v0.23.1", TAGS, ["v0.22.1", "v0.23.1"]), ["v0.23.1", "v0.23.0", "v0.22.2"]);
  // Numbers, not text; and an older tag doesn't bring newer ones.
  assert.deepEqual(tagsIn("v0.10.0", TAGS, ["v0.9.0"]), ["v0.10.0"]);
});

test("the notes are one list under the release's version", () => {
  const notes = joinNotes("v0.23.0", ["## selfchat v0.23.0\n\n- Community pictures\n", "## selfchat v0.22.2\r\n\r\n- A fix\r\n", "## selfchat v0.22.1\n\n"]);
  assert.equal(notes, "## selfchat v0.23.0\n\n- Community pictures\n- A fix\n");
});
