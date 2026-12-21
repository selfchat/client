import assert from "node:assert/strict";
import { test } from "node:test";
import { looksLikeWords, tidyWords } from "./words-shape.ts";

const words =
  "absent able about above abstract accident account achieve acid across actor actress adapt adjust admit adult advance advice afford again agent agree ahead aim";

test("recovery words are recognised however they're laid out", () => {
  const list = words.split(" ");
  assert.ok(looksLikeWords(words));
  assert.ok(looksLikeWords(list.map((w, i) => `${i + 1}. ${w}`).join("\n")));
  assert.ok(looksLikeWords(`here: ${words.toUpperCase()}`));
  assert.ok(looksLikeWords(list.slice(0, 20).join("  ")));
});

test("short messages and long texts aren't checked", () => {
  assert.ok(!looksLikeWords("See you at eight?"));
  assert.ok(!looksLikeWords(words.repeat(20)));
  assert.ok(!looksLikeWords("I am at an old inn by a big sea so do go in as we sat on it to eat pie at ten or so if it is ok"));
});

test("pasted words become one line, and anything else stays", () => {
  const list = words.split(" ");
  assert.equal(tidyWords(list.join("\n")), words);
  assert.equal(tidyWords(list.map((w, i) => `${i + 1}) ${w.toUpperCase()}`).join("\r\n")), words);
  assert.equal(tidyWords("hello\nthere"), "hello\nthere");
});
