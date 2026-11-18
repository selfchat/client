import { Fragment, type ReactNode } from "react";

/** One emoji: a pictograph, a flag, or a keycap, with any modifiers. */
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u;
/** How many emoji a message can be and still show big. */
const JUMBO_MAX = 3;

const graphemes =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

function split(text: string): { emoji: boolean; text: string }[] {
  const parts: { emoji: boolean; text: string }[] = [];
  const pieces = graphemes ? Array.from(graphemes.segment(text), (s) => s.segment) : Array.from(text);
  for (const g of pieces) {
    const emoji = EMOJI.test(g);
    const last = parts[parts.length - 1];
    if (last && last.emoji === emoji && !emoji) last.text += g;
    else parts.push({ emoji, text: g });
  }
  return parts;
}

/** True when a message is only one to three emoji (spaces allowed). */
export function isEmojiOnly(text: string): boolean {
  const parts = split(text.trim()).filter((p) => p.emoji || p.text.trim());
  return parts.length > 0 && parts.length <= JUMBO_MAX && parts.every((p) => p.emoji);
}

/**
 * Message text with each emoji wrapped in `.emoji`, so it's drawn with the
 * colour emoji font a little larger than the text (see styles.css).
 */
export function EmojiText({ text }: { text: string }): ReactNode {
  return split(text).map((p, i) =>
    p.emoji ? (
      <span key={i} className="emoji">
        {p.text}
      </span>
    ) : (
      <Fragment key={i}>{p.text}</Fragment>
    ),
  );
}
