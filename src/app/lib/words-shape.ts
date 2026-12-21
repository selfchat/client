/**
 * Telling text that could be recovery words from everything else, so only
 * that is checked against yours (by the core, on this device). No imports,
 * so `pnpm test:ui` can check it.
 */

/** The words in `text`, without numbers, punctuation or line breaks. */
export function bareWords(text: string): string[] {
  return text.toLowerCase().match(/[a-z]+/g) ?? [];
}

/**
 * Whether `text` looks like a list of recovery words: most of 24 short
 * words with little else. Ordinary sentences rarely do, and being wrong
 * costs only a check.
 */
export function looksLikeWords(text: string): boolean {
  if (text.length > 2000) return false;
  const all = bareWords(text);
  const fit = all.filter((w) => w.length >= 3 && w.length <= 8).length;
  return fit >= 20 && fit >= all.length * 0.6;
}

/**
 * Recovery words as pasted from anywhere (one per line, numbered, a
 * password manager's note), as one line. Text that isn't 24 words is left
 * as it was.
 */
export function tidyWords(text: string): string {
  const words = bareWords(text);
  return words.length === 24 ? words.join(" ") : text;
}
