/**
 * Formatting in messages: code, bold, italic and the rest, and text that
 * only looks like formatting staying as it is. Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { isPlain, parseBlocks, parseInline, plainText } from "./markdown.ts";

test("plain text stays one piece", () => {
  assert.deepEqual(parseInline("hello there"), [{ type: "text", text: "hello there" }]);
  assert.ok(isPlain(parseBlocks("hello\nthere")));
});

test("inline code, with one or two backticks", () => {
  assert.deepEqual(parseInline("run `test` now"), [
    { type: "text", text: "run " },
    { type: "code", text: "test" },
    { type: "text", text: " now" },
  ]);
  assert.deepEqual(parseInline("`` a ` b ``"), [{ type: "code", text: "a ` b" }]);
  // Nothing inside code is formatting.
  assert.deepEqual(parseInline("`**not bold**`"), [{ type: "code", text: "**not bold**" }]);
  // An empty pair or a lone backtick is just text.
  assert.deepEqual(parseInline("``"), [{ type: "text", text: "``" }]);
  assert.deepEqual(parseInline("it's `half"), [{ type: "text", text: "it's `half" }]);
});

test("bold, italic, underline, strikethrough and spoilers", () => {
  assert.deepEqual(parseInline("**b** *i* _i_ __u__ ~~s~~ ||p||"), [
    { type: "bold", children: [{ type: "text", text: "b" }] },
    { type: "text", text: " " },
    { type: "italic", children: [{ type: "text", text: "i" }] },
    { type: "text", text: " " },
    { type: "italic", children: [{ type: "text", text: "i" }] },
    { type: "text", text: " " },
    { type: "underline", children: [{ type: "text", text: "u" }] },
    { type: "text", text: " " },
    { type: "strike", children: [{ type: "text", text: "s" }] },
    { type: "text", text: " " },
    { type: "spoiler", children: [{ type: "text", text: "p" }] },
  ]);
  assert.deepEqual(parseInline("*a **b** c*"), [
    {
      type: "italic",
      children: [
        { type: "text", text: "a " },
        { type: "bold", children: [{ type: "text", text: "b" }] },
        { type: "text", text: " c" },
      ],
    },
  ]);
});

test("text that only looks like formatting", () => {
  for (const s of ["2 * 3 * 4", "snake_case_name", "a * b", "**", "* list-ish", "price: 5*", "https://example.com/a_b_c*d*"]) {
    assert.ok(isPlain(parseBlocks(s)) || parseBlocks(s)[0].type === "list", s);
  }
  assert.deepEqual(parseInline("\\*not italic\\*"), [{ type: "text", text: "*not italic*" }]);
});

test("code blocks, with and without a language", () => {
  assert.deepEqual(parseBlocks("```t```"), [{ type: "code", lang: "", text: "t" }]);
  assert.deepEqual(parseBlocks("look:\n```rust\nfn main() {}\n```\ndone"), [
    { type: "text", inline: [{ type: "text", text: "look:" }] },
    { type: "code", lang: "rust", text: "fn main() {}" },
    { type: "text", inline: [{ type: "text", text: "done" }] },
  ]);
  assert.deepEqual(parseBlocks("```\n  keep\n    indents\n```"), [{ type: "code", lang: "", text: "  keep\n    indents" }]);
  // Never closed: text.
  assert.equal(parseBlocks("```\nopen")[0].type, "text");
});

test("headings, quotes and lists", () => {
  assert.deepEqual(parseBlocks("# Title"), [{ type: "heading", level: 1, inline: [{ type: "text", text: "Title" }] }]);
  assert.ok(isPlain(parseBlocks("#hashtag")));
  assert.deepEqual(parseBlocks("> quoted\n> more\nafter"), [
    { type: "quote", children: [{ type: "text", inline: [{ type: "text", text: "quoted\nmore" }] }] },
    { type: "text", inline: [{ type: "text", text: "after" }] },
  ]);
  assert.deepEqual(parseBlocks("- one\n- two"), [
    { type: "list", ordered: false, start: 1, items: [[{ type: "text", text: "one" }], [{ type: "text", text: "two" }]] },
  ]);
  assert.deepEqual(parseBlocks("3. three\n4. four"), [
    { type: "list", ordered: true, start: 3, items: [[{ type: "text", text: "three" }], [{ type: "text", text: "four" }]] },
  ]);
});

test("the words without the marks, for previews", () => {
  assert.equal(plainText("**hi** `code` ||secret||"), "hi code ▒▒▒");
  assert.equal(plainText("```js\nlet a = 1;\n```"), "let a = 1;");
});
