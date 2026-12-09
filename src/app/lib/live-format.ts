/**
 * Formatting shown while you type: the message bar's text cut into
 * pieces, each with how it looks (bold, code, a dimmed mark). Every
 * character stays, marks included, in order, so the pieces drawn behind
 * the box line up with what's typed in it. Follows the same marks as
 * messages (markdown.ts), more loosely: it's only a preview.
 */

export type Look = "bold" | "italic" | "underline" | "strike" | "spoiler" | "code" | "mark" | "heading" | "quote";

export interface Piece {
  text: string;
  look: Look[];
}

const PAIRS: { mark: string; look: Look }[] = [
  { mark: "**", look: "bold" },
  { mark: "__", look: "underline" },
  { mark: "~~", look: "strike" },
  { mark: "||", look: "spoiler" },
  { mark: "*", look: "italic" },
  { mark: "_", look: "italic" },
];
const ESCAPABLE = new Set([..."\\`*_~|>#-.[]()"]);
const WORD = /[\p{L}\p{N}]/u;

function run(s: string, i: number, ch: string): number {
  let n = 0;
  while (s[i + n] === ch) n++;
  return n;
}

/** Where a code span of `n` backticks closes, or -1. */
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

/** Where `mark`, opened at `open`, closes on this line, or -1. */
function closeMark(s: string, open: number, mark: string): number {
  const from = open + mark.length;
  if (!s[from] || /\s/.test(s[from])) return -1;
  const single = mark.length === 1;
  // `_` only at word edges: snake_case stays as it is.
  if (mark === "_" && open > 0 && WORD.test(s[open - 1])) return -1;
  for (let k = from + 1; k <= s.length - mark.length; k++) {
    if (s[k] === "`") {
      // Marks inside code don't count.
      const n = run(s, k, "`");
      const c = closeCode(s, k + n, n);
      if (c >= 0) k = c + n - 1;
      continue;
    }
    if (!s.startsWith(mark, k) || /\s/.test(s[k - 1])) continue;
    if (single && mark === "*" && (s[k + 1] === "*" || s[k - 1] === "*")) {
      // Part of a run: `***both***` closes italic on the run's last mark.
      const r = run(s, k, "*");
      if (r === 1 || s[k - 1] === "*") continue;
      return k + r - 1;
    }
    if (!single) {
      // `***both***`: bold closes so the italic inside keeps its mark.
      const r = run(s, k, mark[0]);
      if (r > mark.length) return k + r - mark.length;
    }
    if (mark === "_" && k + 1 < s.length && WORD.test(s[k + 1])) continue;
    return k;
  }
  return -1;
}

/** One line's text, cut into pieces. */
function inline(s: string, look: Look[], push: (text: string, look: Look[]) => void) {
  let i = 0;
  let plain = "";
  const flush = () => {
    push(plain, look);
    plain = "";
  };
  while (i < s.length) {
    const c = s[i];
    if (c === "\\" && i + 1 < s.length && ESCAPABLE.has(s[i + 1])) {
      flush();
      push("\\", [...look, "mark"]);
      plain += s[i + 1];
      i += 2;
      continue;
    }
    if (c === "`") {
      const n = run(s, i, "`");
      const k = closeCode(s, i + n, n);
      if (k >= 0) {
        flush();
        push(s.slice(i, i + n), [...look, "mark"]);
        push(s.slice(i + n, k), [...look, "code"]);
        push(s.slice(k, k + n), [...look, "mark"]);
        i = k + n;
      } else {
        plain += s.slice(i, i + n);
        i += n;
      }
      continue;
    }
    const pair = PAIRS.find((p) => s.startsWith(p.mark, i));
    const close = pair ? closeMark(s, i, pair.mark) : -1;
    if (pair && close > 0) {
      const len = pair.mark.length;
      flush();
      push(pair.mark, [...look, "mark"]);
      inline(s.slice(i + len, close), [...look, pair.look], push);
      push(s.slice(close, close + len), [...look, "mark"]);
      i = close + len;
      continue;
    }
    plain += pair ? pair.mark : c;
    i += pair ? pair.mark.length : 1;
  }
  flush();
}

export function livePieces(text: string): Piece[] {
  const out: Piece[] = [];
  const push = (t: string, look: Look[]) => {
    if (!t) return;
    const last = out[out.length - 1];
    if (last && last.look.length === look.length && last.look.every((l, i) => l === look[i])) last.text += t;
    else out.push({ text: t, look: [...look] });
  };
  const lines = text.split("\n");
  let fence = false;
  lines.forEach((line, i) => {
    const nl = i < lines.length - 1 ? "\n" : "";
    if (/^\s*```/.test(line)) {
      // ```code``` on one line is code between two marks.
      const one = !fence && /^(\s*```)(.*?)(```)\s*$/.exec(line);
      if (one && one[2]) {
        push(one[1], ["mark"]);
        push(one[2], ["code"]);
        push(line.slice(one[1].length + one[2].length), ["mark"]);
      } else {
        fence = !fence;
        push(line, ["mark"]);
      }
      push(nl, []);
      return;
    }
    if (fence) {
      push(line + nl, ["code"]);
      return;
    }
    const block = /^(#{1,3} )/.exec(line) ?? /^(>\s?)/.exec(line) ?? /^(\s*(?:[-*]|\d+\.) )/.exec(line);
    const base: Look[] = block ? (block[1].startsWith("#") ? ["heading"] : block[1].startsWith(">") ? ["quote"] : []) : [];
    if (block) push(block[1], [...base, "mark"]);
    inline(line.slice(block ? block[1].length : 0), base, push);
    push(nl, []);
  });
  return out;
}
