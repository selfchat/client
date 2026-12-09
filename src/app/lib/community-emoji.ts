/**
 * A community's own emoji: a small picture and a short name, written
 * `:name:` in messages and reactions. The names follow the protocol's
 * rules (`selfchat_proto::community::valid_emoji_name`): lowercase
 * letters, digits and `_`, 2 to 32 characters.
 */

export interface NamedEmoji {
  name: string;
}

/** Bytes in an emoji's picture, at most. */
export const EMOJI_FILE_MAX = 256 * 1024;
/** The picture types an emoji can be. */
export const EMOJI_TYPES = ["image/png", "image/gif", "image/webp"];

/** Whether `name` can name an emoji. */
export function validEmojiName(name: string): boolean {
  return /^[a-z0-9_]{2,32}$/.test(name);
}

/** A name for an emoji from its picture's file name, not one of `taken`: `Party Parrot.gif` → `party_parrot`. */
export function emojiNameFrom(fileName: string, taken: string[] = []): string {
  let base = fileName
    .replace(/\.[^.]*$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
  if (base.length < 2) base = `emoji${base}`.slice(0, 32);
  if (!taken.includes(base)) return base;
  for (let i = 2; ; i++) {
    const next = `${base.slice(0, 32 - String(i).length - 1)}_${i}`;
    if (!taken.includes(next)) return next;
  }
}

/** Text split into plain pieces and the community emoji it names (`:name:`). Unknown names stay text. */
export function withCommunityEmoji<E extends NamedEmoji>(text: string, emoji: E[]): (string | E)[] {
  if (!emoji.length || !text.includes(":")) return [text];
  const byName = new Map(emoji.map((e) => [e.name, e]));
  const out: (string | E)[] = [];
  let last = 0;
  for (const m of text.matchAll(/:([a-z0-9_]{2,32}):/g)) {
    const e = byName.get(m[1]);
    if (!e) continue;
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(e);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
