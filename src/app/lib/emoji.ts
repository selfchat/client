/**
 * The emoji list for the emoji panel, reactions and `:name` suggestions:
 * every emoji with its name, short names (`:joy:`), search words and skin
 * tones. The list ships with the app (served at /emojibase, see
 * vite.config.ts), so it works offline. Also the emoji you use most, kept
 * on this device.
 */

export interface Emoji {
  /** The emoji itself, with no skin tone. */
  emoji: string;
  /** Its name, "face with tears of joy". */
  label: string;
  /** Short names without colons, the first one shown: ["joy"]. */
  names: string[];
  /** Search words: "laugh", "lol". */
  tags: string[];
  /** Which of `EMOJI_GROUPS` it's in. */
  group: EmojiGroup;
  /** The same emoji in each skin tone, light to dark, when it has them. */
  skins?: string[];
}

export type EmojiGroup = "people" | "nature" | "food" | "travel" | "activities" | "objects" | "symbols" | "flags";

/** The panel's sections, in order, with the emojibase group numbers each one holds. */
export const EMOJI_GROUPS: { key: EmojiGroup; label: string; from: number[] }[] = [
  { key: "people", label: "People", from: [0, 1] },
  { key: "nature", label: "Nature", from: [3] },
  { key: "food", label: "Food and drink", from: [4] },
  { key: "activities", label: "Activities", from: [6] },
  { key: "travel", label: "Travel and places", from: [5] },
  { key: "objects", label: "Objects", from: [7] },
  { key: "symbols", label: "Symbols", from: [8] },
  { key: "flags", label: "Flags", from: [9] },
];

/** Skin tones, as you pick them: none, then light to dark. */
export const SKIN_TONES = ["✋", "✋🏻", "✋🏼", "✋🏽", "✋🏾", "✋🏿"];

/** The newest emoji version the app's emoji font draws; newer ones would show as boxes. */
const NEWEST = 16;

interface RawEmoji {
  label: string;
  hexcode: string;
  emoji: string;
  tags?: string[];
  group?: number;
  order?: number;
  version: number;
  skins?: { emoji: string; tone?: number | number[] }[];
}

/** Turns emojibase's data and short names into the list, in order. Exported for tests. */
export function buildEmoji(raw: RawEmoji[], shortcodes: Record<string, string | string[]>): Emoji[] {
  const groupOf = new Map<number, EmojiGroup>();
  for (const g of EMOJI_GROUPS) for (const n of g.from) groupOf.set(n, g.key);
  return raw
    .filter((e) => e.group !== undefined && groupOf.has(e.group) && e.version <= NEWEST)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((e) => {
      const sc = shortcodes[e.hexcode];
      const names = sc === undefined ? [] : Array.isArray(sc) ? sc : [sc];
      // Only one tone for the whole emoji (not two people with two tones).
      const skins = e.skins?.filter((s) => typeof s.tone === "number").map((s) => s.emoji);
      return {
        emoji: e.emoji,
        label: e.label,
        names: names.length ? names : [e.label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")],
        tags: e.tags ?? [],
        group: groupOf.get(e.group!)!,
        ...(skins && skins.length === 5 ? { skins } : {}),
      };
    });
}

let loading: Promise<Emoji[]> | null = null;
let loaded: Emoji[] | null = null;

/** The emoji list, fetched once. */
export function loadEmoji(): Promise<Emoji[]> {
  loading ??= Promise.all([
    fetch("/emojibase/en/data.json").then((r) => r.json() as Promise<RawEmoji[]>),
    fetch("/emojibase/en/shortcodes/github.json").then((r) => r.json() as Promise<Record<string, string | string[]>>),
  ])
    .then(([raw, sc]) => (loaded = buildEmoji(raw, sc)))
    .catch((e) => {
      loading = null;
      throw e;
    });
  return loading;
}

/** The list if it's already here, for drawing without waiting. */
export function emojiNow(): Emoji[] | null {
  return loaded;
}

/** The emoji in a skin tone (0 for none), or as it is when it has no tones. */
export function withTone(e: Emoji, tone: number): string {
  return tone > 0 && e.skins ? e.skins[tone - 1] : e.emoji;
}

/** Emoji whose short name, name or search words match `query`, best first. */
export function searchEmoji(list: Emoji[], query: string, limit = Infinity): Emoji[] {
  const q = query.trim().toLowerCase().replace(/^:|:$/g, "");
  if (!q) return [];
  const words = q.split(/[\s_]+/).filter(Boolean);
  const scored: { e: Emoji; s: number; i: number }[] = [];
  list.forEach((e, i) => {
    let s = 0;
    if (e.names.some((n) => n === q)) s = 100;
    else if (e.names.some((n) => n.startsWith(q))) {
      // The closest name first: :fir finds :fire: before :firefighter:.
      const extra = Math.min(...e.names.filter((n) => n.startsWith(q)).map((n) => n.length - q.length));
      s = 80 - Math.min(extra, 10);
    }
    else if (e.label.toLowerCase() === q) s = 75;
    else {
      const hay = [...e.names.flatMap((n) => n.split("_")), ...e.label.toLowerCase().split(/[\s:-]+/), ...e.tags.map((t) => t.toLowerCase())];
      // Every word typed starts one of its words.
      if (words.every((w) => hay.some((h) => h.startsWith(w)))) s = words.length === 1 && e.tags.includes(q) ? 60 : 40;
    }
    if (s) scored.push({ e, s, i });
  });
  scored.sort((a, b) => b.s - a.s || a.i - b.i);
  return scored.slice(0, limit).map((x) => x.e);
}

/** Finds the emoji for an emoji character, ignoring skin tones and the emoji marker. */
export function emojiInfo(list: Emoji[], emoji: string): Emoji | undefined {
  const bare = (s: string) => s.replace(/[\u{1F3FB}-\u{1F3FF}️]/gu, "");
  const b = bare(emoji);
  return list.find((e) => e.emoji === emoji || bare(e.emoji) === b);
}

/** How the panel shows an emoji's short name: ":joy:". */
export function shortName(e: Emoji): string {
  return `:${e.names[0]}:`;
}

/**
 * The `:name` being typed right before the caret, for suggestions: at
 * least two letters after a colon that starts a word.
 */
export function typingEmoji(text: string, caret: number): { query: string; start: number } | null {
  const m = /(^|\s):([a-z0-9_+-]{2,})$/i.exec(text.slice(0, caret));
  return m ? { query: m[2], start: caret - m[2].length - 1 } : null;
}

// --- The emoji you use most, on this device ------------------------------

const FREQUENT_KEY = "selfchat.frequentEmoji";
/** Shown before you've used any. */
export const STARTER_EMOJI = ["😂", "👍", "❤️", "😭", "🔥", "🙏", "😊", "🎉", "😮", "👀", "✅", "💀"];

type Uses = Record<string, { n: number; at: number }>;

function readUses(): Uses {
  try {
    return JSON.parse(localStorage.getItem(FREQUENT_KEY) ?? "{}") as Uses;
  } catch {
    return {};
  }
}

/** Ranks uses: how often, with recent ones counting more. Exported for tests. */
export function rankUses(uses: Uses, now: number): string[] {
  const week = 7 * 24 * 3600_000;
  const score = (u: { n: number; at: number }) => u.n / (1 + (now - u.at) / week);
  return Object.entries(uses)
    .sort((a, b) => score(b[1]) - score(a[1]))
    .map(([e]) => e);
}

/** The emoji you use most, then starters to fill it to `count`. */
export function frequentEmoji(count = 16): string[] {
  return [...new Set([...rankUses(readUses(), Date.now()), ...STARTER_EMOJI])].slice(0, count);
}

/** Counts a use of an emoji, in a message or a reaction. */
export function countEmoji(emoji: string) {
  try {
    const uses = readUses();
    const u = uses[emoji] ?? { n: 0, at: 0 };
    uses[emoji] = { n: u.n + 1, at: Date.now() };
    // Keep the 60 most used, so it doesn't grow forever.
    const keep = new Set(rankUses(uses, Date.now()).slice(0, 60));
    for (const k of Object.keys(uses)) if (!keep.has(k)) delete uses[k];
    localStorage.setItem(FREQUENT_KEY, JSON.stringify(uses));
  } catch {
    // Not remembered; the starters still show.
  }
}

const TONE_KEY = "selfchat.skinTone";

export function savedTone(): number {
  try {
    const t = Number(localStorage.getItem(TONE_KEY) ?? 0);
    return t >= 0 && t <= 5 ? t : 0;
  } catch {
    return 0;
  }
}

export function saveTone(tone: number) {
  try {
    localStorage.setItem(TONE_KEY, String(tone));
  } catch {
    // Applies until the panel closes.
  }
}

/** A completed short name must match a name or alias exactly. */
export function exactEmoji(list: Emoji[], name: string, tone: number) {
  const key = name.toLowerCase();
  const match = list.find((e) => e.names.includes(key));
  return match && withTone(match, tone);
}

export const composerEmoji = {
  preload() {
    void loadEmoji().catch(() => {});
  },
  resolve(name: string) {
    return exactEmoji(emojiNow() ?? [], name, savedTone());
  },
  find(query: string): { emoji: string; name: string }[] {
    const list = emojiNow();
    if (!list) {
      void loadEmoji().catch(() => {});
      return [];
    }
    const tone = savedTone();
    return searchEmoji(list, query, 8).map((e) => ({ emoji: withTone(e, tone), name: e.names[0] }));
  },
  picked: countEmoji,
};
