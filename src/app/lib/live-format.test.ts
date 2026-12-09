/**
 * Formatting shown while you type. Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { livePieces, type Look } from "./live-format.ts";

/** The pieces as "text:look+look", marks as "~text". */
const show = (text: string) =>
  livePieces(text).map((p) => (p.look.includes("mark") ? `~${p.text}` : p.look.length ? `${p.text}:${p.look.join("+")}` : p.text));

test("every character stays, in order", () => {
  const samples = [
    "plain",
    "**bold** and *it* and _it_ and __u__ ~~s~~ ||sp||",
    "***both*** `co*de*` ``a ` b``",
    "# Title\n> quote **b**\n- item\n1. one",
    "```rust\nfn main() {}\n```\nafter",
    "```one line```",
    "half **open and *odd",
    "snake_case_name 2*3*4 \\*not\\*",
    "emoji 😂 **😂** ||🙈||",
    "",
  ];
  for (const s of samples) assert.equal(livePieces(s).map((p) => p.text).join(""), s, s);
});

test("marks are dimmed and the text between them formatted", () => {
  assert.deepEqual(show("a **b** c"), ["a ", "~**", "b:bold", "~**", " c"]);
  assert.deepEqual(show("*i* ~~s~~ ||x||"), ["~*", "i:italic", "~*", " ", "~~~", "s:strike", "~~~", " ", "~||", "x:spoiler", "~||"]);
  assert.deepEqual(show("`c*d*`"), ["~`", "c*d*:code", "~`"]);
});

test("both bold and italic", () => {
  const p = livePieces("***b***");
  const inner = p.find((x) => x.text === "b");
  assert.deepEqual(inner?.look, ["bold", "italic"] as Look[]);
});

test("marks that don't pair stay plain", () => {
  assert.deepEqual(show("snake_case_name"), ["snake_case_name"]);
  assert.deepEqual(show("2 * 3 * 4"), ["2 * 3 * 4"]);
  assert.deepEqual(show("**open"), ["**open"]);
});

test("blocks: headings, quotes, lists and code", () => {
  assert.deepEqual(show("# Hi"), ["~# ", "Hi:heading"]);
  assert.deepEqual(show("> q"), ["~> ", "q:quote"]);
  assert.deepEqual(show("- x"), ["~- ", "x"]);
  assert.deepEqual(show("```\nlet a\n```"), ["~```", "\n", "let a\n:code", "~```"]);
});
