/**
 * Filters typed into a search box: `from:Alice`, `mentions:Bob`,
 * `has:picture`, `before:2026-12-01`, `after:yesterday`, `during:today`,
 * and in a community `in:general` (one channel).
 * What's left over are the words to find. Names with spaces go in quotes
 * (`from:"Alice Smith"`). A filter that names nobody or no date is left
 * in the words, so a typo never quietly widens the search.
 */
import type { SearchFilter, SearchHas } from "../core/bindings";

export interface SearchPerson {
  identityId: string;
  name: string;
}

export type FilterKey = "from" | "mentions" | "has" | "before" | "after" | "during" | "in";

/** A channel `in:` can name. */
export interface SearchChannel {
  id: string;
  name: string;
}

/** The filters, in the order the suggestions show them. */
/** How a filter in use reads on its chip. */
export const CHIP_LABEL: Record<FilterKey, string> = {
  from: "From",
  mentions: "Mentions",
  has: "Has",
  before: "Before",
  after: "After",
  during: "On",
  in: "In",
};

/** `text` without one filter (its exact text), for a chip's remove button. */
export function removeFilter(text: string, raw: string): string {
  const at = text.indexOf(raw);
  if (at < 0) return text;
  return `${text.slice(0, at)}${text.slice(at + raw.length)}`.replace(/\s{2,}/g, " ").trimStart();
}

export const FILTERS: { key: FilterKey; label: string; hint: string }[] = [
  { key: "from", label: "From a specific person", hint: "from: name" },
  { key: "mentions", label: "Mentions a specific person", hint: "mentions: name" },
  { key: "has", label: "Has a file, picture, video or link", hint: "has: picture" },
  { key: "before", label: "Sent before a date", hint: "before: 2026-12-01" },
  { key: "after", label: "Sent after a date", hint: "after: yesterday" },
  { key: "during", label: "Sent on a date", hint: "during: today" },
  { key: "in", label: "In a specific channel", hint: "in: channel" },
];

/** The channel a typed name means: an exact name first, then one that starts with it. */
export function findChannel(name: string, channels: SearchChannel[]): SearchChannel | null {
  const n = name.trim().toLowerCase().replace(/^#/, "");
  if (!n) return null;
  return channels.find((c) => c.name.toLowerCase() === n) ?? channels.find((c) => c.name.toLowerCase().startsWith(n)) ?? null;
}

/** What `has:` accepts, and the word each shows as. */
export const HAS: { value: SearchHas; word: string; label: string }[] = [
  { value: "file", word: "file", label: "A file" },
  { value: "image", word: "picture", label: "A picture" },
  { value: "video", word: "video", label: "A video" },
  { value: "link", word: "link", label: "A link" },
];

const HAS_WORDS: Record<string, SearchHas> = {
  file: "file",
  files: "file",
  picture: "image",
  pictures: "image",
  image: "image",
  images: "image",
  photo: "image",
  video: "video",
  videos: "video",
  link: "link",
  links: "link",
};

const DAY = 24 * 60 * 60 * 1000;

/** The start of a day (local time), from `today`, `yesterday` or `YYYY-MM-DD`. */
export function parseDay(text: string, now = new Date()): number | null {
  const t = text.trim().toLowerCase();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (t === "today") return midnight;
  if (t === "yesterday") return new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
  const day = new Date(y, mo, d);
  return day.getFullYear() === y && day.getMonth() === mo && day.getDate() === d ? day.getTime() : null;
}

/** The person a typed name means: an exact name first, then one that starts with it. */
export function findPerson(name: string, people: SearchPerson[]): SearchPerson | null {
  const n = name.trim().toLowerCase().replace(/^@/, "");
  if (!n) return null;
  return people.find((p) => p.name.toLowerCase() === n) ?? people.find((p) => p.name.toLowerCase().startsWith(n)) ?? null;
}

const TOKEN = /(\S+?):(?:"([^"]*)"?|(\S*))/y;

export interface ParsedSearch {
  /** The words to find. */
  words: string;
  /** Everything the filters ask for (the chat isn't set here). */
  filter: Omit<SearchFilter, "chatId">;
  /** The channel `in:` named, in a community. */
  channel: string | null;
  /** Whether any filter applied. */
  filtered: boolean;
  /** Each filter that applied: its key, what it names, and the text it came from. */
  used: { key: FilterKey; value: string; raw: string }[];
}

/** Splits a typed search into its words and its filters. */
export function parseSearch(text: string, people: SearchPerson[], now = new Date(), channels: SearchChannel[] = []): ParsedSearch {
  const filter: Omit<SearchFilter, "chatId"> = { from: null, has: null, mentions: null, before: null, after: null };
  let channel: string | null = null;
  const words: string[] = [];
  const used: ParsedSearch["used"] = [];
  let i = 0;
  while (i < text.length) {
    if (/\s/.test(text[i])) {
      i++;
      continue;
    }
    TOKEN.lastIndex = i;
    const m = TOKEN.exec(text);
    const end = m ? TOKEN.lastIndex : (/\s/.exec(text.slice(i))?.index ?? text.length - i) + i;
    const raw = text.slice(i, end);
    i = end;
    if (!m) {
      words.push(raw);
      continue;
    }
    const key = m[1].toLowerCase();
    const value = m[2] ?? m[3] ?? "";
    let named: string | null = null;
    if (key === "from" || key === "mentions") {
      const p = findPerson(value, people);
      if (p) {
        filter[key] = p.identityId;
        named = p.name;
      }
    } else if (key === "has") {
      const h = HAS_WORDS[value.toLowerCase()];
      if (h) {
        filter.has = h;
        named = HAS.find((x) => x.value === h)!.label;
      }
    } else if (key === "in" && channels.length) {
      const c = findChannel(value, channels);
      if (c) {
        channel = c.id;
        named = `#${c.name}`;
      }
    } else if (key === "before" || key === "after" || key === "during") {
      const day = parseDay(value, now);
      if (day != null) {
        if (key === "before") filter.before = day;
        else if (key === "after") filter.after = day + DAY;
        else {
          filter.after = day;
          filter.before = day + DAY;
        }
        named = new Date(day).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
      }
    }
    if (named != null) used.push({ key: key as FilterKey, value: named, raw });
    else words.push(raw);
  }
  return { words: words.join(" "), filter, channel, filtered: used.length > 0, used };
}

/** The filter being typed at the end of `text`, for suggestions: its key and what's typed after it. */
export function typingFilter(text: string): { key: FilterKey; value: string; start: number } | null {
  const m = /(?:^|\s)(from|mentions|has|before|after|during|in):("?[^"\s]*)$/i.exec(text);
  if (!m) return null;
  return { key: m[1].toLowerCase() as FilterKey, value: m[2].replace(/^"/, ""), start: text.length - m[0].trimStart().length };
}

/** `text` with the filter being typed at its end replaced by a finished one. */
export function completeFilter(text: string, key: FilterKey, value: string): string {
  const typing = typingFilter(text);
  const base = typing ? text.slice(0, typing.start) : text.replace(/\S*$/, "");
  if (!value) return `${base}${key}:`;
  const v = /\s/.test(value) ? `"${value}"` : value;
  return `${base}${key}:${v} `;
}
