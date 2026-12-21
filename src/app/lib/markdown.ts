/**
 * Formatting in messages, the same in direct chats, groups and community
 * channels. The text people send is never changed: it's read here each
 * time it's shown, so a message from an older app looks the same, and a
 * message that only looks like formatting by accident still reads fine.
 *
 * Blocks: ```code blocks``` (with a language for colours: ```rust),
 * `# headings` (1 to 3), `> quotes`, `- lists` and `1. lists`.
 * Inline: `code`, ``code with ` in it``, **bold**, *italic* or _italic_,
 * __underline__, ~~strikethrough~~ and ||spoilers||. A backslash shows
 * the next mark as it is (\*not italic\*). No HTML, ever: everything
 * becomes plain text in the end.
 */

import { MESSAGE_LINK, wordMessageLinks } from "./message-links.ts";

export type Inline =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "bold" | "italic" | "underline" | "strike" | "spoiler"; children: Inline[] };

export type Block =
  | { type: "text"; inline: Inline[] }
  | { type: "code"; lang: string; text: string }
  | { type: "heading"; level: 1 | 2 | 3; inline: Inline[] }
  | { type: "quote"; children: Block[] }
  | { type: "list"; ordered: boolean; start: number; items: Inline[][] };

/** Marks a backslash can escape. */
const ESCAPABLE = new Set([..."\\`*_~|>#-.[]()"]);

/** Paired marks, longest first so ** wins over *. */
const PAIRS: { mark: string; type: "bold" | "italic" | "underline" | "strike" | "spoiler" }[] = [
  { mark: "**", type: "bold" },
  { mark: "__", type: "underline" },
  { mark: "~~", type: "strike" },
  { mark: "||", type: "spoiler" },
  { mark: "*", type: "italic" },
  { mark: "_", type: "italic" },
];

const URL_START = new RegExp(`^(?:https?://[^\\s<>]+|${MESSAGE_LINK})`);
const WORD = /[\p{L}\p{N}]/u;

/** How many of `ch` in a row start at `i`. */
function run(s: string, i: number, ch: string): number {
  let n = 0;
  while (s[i + n] === ch) n++;
  return n;
}

/** Where a code span of `n` backticks opened just before `from` closes, or -1. */
function closeCode(s: string, from: number, n: number): number {
  let j = from;
  while (j < s.length) {
    const k = s.indexOf("`", j);
    if (k < 0) return -1;
    const r = run(s, k, "`");
    if (r === n) return k;
    j = k + r;
  }
  return -1;
}

/** Where `mark` closes, from `from` on, skipping code spans and escapes; -1 if it doesn't. */
function closeMark(s: string, from: number, mark: string): number {
  const single = mark.length === 1;
  let j = from;
  while (j < s.length) {
    const c = s[j];
    if (c === "\\" && ESCAPABLE.has(s[j + 1] ?? "")) {
      j += 2;
      continue;
    }
    if (c === "`") {
      const n = run(s, j, "`");
      const end = closeCode(s, j + n, n);
      j = end < 0 ? j + n : end + n;
      continue;
    }
    if (s.startsWith(mark, j) && j > from) {
      // A single * or _ next to another of the same is part of a double one.
      const doubled = single && (s[j + 1] === mark || s[j - 1] === mark);
      const spaced = single && /\s/.test(s[j - 1] ?? "");
      // snake_case_words stay words.
      const midWord = mark === "_" && WORD.test(s[j + 1] ?? "");
      if (!doubled && !spaced && !midWord) return j;
    }
    j++;
  }
  return -1;
}

/** Inline formatting in one piece of text. */
export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  let buf = "";
  const flush = () => {
    if (buf) out.push({ type: "text", text: buf });
    buf = "";
  };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "\\" && ESCAPABLE.has(s[i + 1] ?? "")) {
      buf += s[i + 1];
      i += 2;
      continue;
    }
    // Links stay whole: their underscores and stars aren't formatting.
    if ((c === "h" || c === "s") && (i === 0 || !WORD.test(s[i - 1]))) {
      const url = URL_START.exec(s.slice(i));
      if (url) {
        buf += url[0];
        i += url[0].length;
        continue;
      }
    }
    if (c === "`") {
      const n = run(s, i, "`");
      const end = closeCode(s, i + n, n);
      if (end > i + n) {
        let code = s.slice(i + n, end);
        // `` `like this` ``: one space each side is padding.
        if (code.length > 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim()) code = code.slice(1, -1);
        flush();
        out.push({ type: "code", text: code });
        i = end + n;
      } else {
        buf += s.slice(i, i + n);
        i += n;
      }
      continue;
    }
    const pair = PAIRS.find(({ mark }) => s.startsWith(mark, i));
    if (pair) {
      const { mark } = pair;
      const after = s[i + mark.length] ?? "";
      const opens =
        after !== "" &&
        !/\s/.test(after) &&
        !(mark.length === 1 && after === mark) &&
        !(mark === "_" && i > 0 && WORD.test(s[i - 1]));
      const end = opens ? closeMark(s, i + mark.length, mark) : -1;
      if (end > i + mark.length) {
        flush();
        out.push({ type: pair.type, children: parseInline(s.slice(i + mark.length, end)) });
        i = end + mark.length;
        continue;
      }
      buf += mark;
      i += mark.length;
      continue;
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}

const FENCE = /^\s*```/;
const ONE_LINE_CODE = /^\s*```([^`]+)```\s*$/;
const HEADING = /^(#{1,3}) +(\S.*)$/;
const QUOTE = /^> ?(.*)$/;
const LIST_ITEM = /^\s*(?:([-*+])|(\d{1,9})[.)]) +(\S.*)$/;

/** The blocks of a message. */
export function parseBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ type: "text", inline: parseInline(para.join("\n")) });
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const one = ONE_LINE_CODE.exec(line);
    if (one) {
      flush();
      blocks.push({ type: "code", lang: "", text: one[1] });
      i++;
      continue;
    }
    if (FENCE.test(line)) {
      const rest = line.replace(FENCE, "");
      // ```rust: a language. ```some code: the first line of code.
      const lang = /^[\w+#.-]{1,20}$/.test(rest.trim()) ? rest.trim() : "";
      const body: string[] = lang || !rest.trim() ? [] : [rest];
      let j = i + 1;
      let closed = false;
      for (; j < lines.length; j++) {
        const l = lines[j];
        if (l.trimEnd().endsWith("```")) {
          const before = l.trimEnd().slice(0, -3);
          if (before.trim()) body.push(before);
          closed = true;
          break;
        }
        body.push(l);
      }
      if (closed) {
        flush();
        blocks.push({ type: "code", lang: lang.toLowerCase(), text: body.join("\n") });
        i = j + 1;
        continue;
      }
      // Never closed: it's just text.
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      blocks.push({ type: "heading", level: heading[1].length as 1 | 2 | 3, inline: parseInline(heading[2]) });
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      flush();
      const quoted: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) {
        quoted.push(QUOTE.exec(lines[i])![1]);
        i++;
      }
      blocks.push({ type: "quote", children: parseBlocks(quoted.join("\n")) });
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item) {
      flush();
      const ordered = !!item[2];
      const start = ordered ? Number(item[2]) : 1;
      const items: Inline[][] = [];
      while (i < lines.length) {
        const m = LIST_ITEM.exec(lines[i]);
        if (!m || !!m[2] !== ordered) break;
        items.push(parseInline(m[3]));
        i++;
      }
      blocks.push({ type: "list", ordered, start, items });
      continue;
    }
    para.push(line);
    i++;
  }
  flush();
  return blocks;
}

/** True when the text has no formatting at all, so it can be shown as it is. */
export function isPlain(blocks: Block[]): boolean {
  return blocks.length === 1 && blocks[0].type === "text" && blocks[0].inline.every((n) => n.type === "text");
}

/** The words of some formatted text, without its marks: for previews and notifications. */
export function plainText(text: string): string {
  const inline = (nodes: Inline[]): string =>
    nodes.map((n) => (n.type === "text" || n.type === "code" ? n.text : n.type === "spoiler" ? "▒▒▒" : inline(n.children))).join("");
  const block = (b: Block): string =>
    b.type === "code"
      ? b.text
      : b.type === "quote"
        ? b.children.map(block).join("\n")
        : b.type === "list"
          ? b.items.map(inline).join("\n")
          : inline(b.inline);
  return wordMessageLinks(parseBlocks(text).map(block).join("\n"));
}
