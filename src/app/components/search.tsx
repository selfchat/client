/**
 * Searching messages on this device: the search bar in a chat, and the
 * results the Ctrl+K switcher shows. Nothing leaves the device; the index
 * lives in the encrypted database. Filters are typed into the box
 * (`from:Alice has:picture`), with suggestions as you go.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { plainText } from "../lib/markdown";
import { useQuery } from "@tanstack/react-query";
import { AtSign, Clock, File, Film, ImagePlus, Link, Search, SlidersHorizontal, UserRound, X } from "@selfchat/ui/icons";
import { AnimatePresence, motion } from "motion/react";
import { Avatar, Spinner, cn, collapse } from "@selfchat/ui";
import { api, type ChatSummary, type Message, type SearchFilter } from "../core/api";
import { useProfile } from "../core/queries";
import { useUi } from "../core/ui-store";
import { dayLabel } from "../lib/format";
import { CHIP_LABEL, completeFilter, FILTERS, HAS, parseSearch, removeFilter, typingFilter, type FilterKey, type SearchPerson } from "../lib/search-filters";

export interface SearchOptions {
  /** Only in this chat or channel. */
  chatId?: string | null;
  /** Who `from:` and `mentions:` can name. */
  people?: SearchPerson[];
}

/** Waits until typing pauses. */
function useSettled<T>(value: T, ms = 200): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

/** Whether a typed search is enough to look: two letters, or a filter. */
export function searchReady(query: string, people: SearchPerson[] = []): boolean {
  const p = parseSearch(query.trim(), people);
  return p.filtered || p.words.replace(/[^\p{L}\p{N}]/gu, "").length >= 2;
}

/** Messages matching `query` (two letters, or a filter), newest first. */
export function useMessageSearch(query: string, opts: SearchOptions = {}) {
  const q = useSettled(query.trim());
  const people = opts.people ?? [];
  const parsed = parseSearch(q, people);
  const filter: SearchFilter = { chatId: opts.chatId ?? null, ...parsed.filter };
  return useQuery({
    queryKey: ["search", parsed.words, filter],
    queryFn: () => api.searchMessages(parsed.words, filter),
    enabled: searchReady(q, people),
    staleTime: 5_000,
  });
}

/** What a result shows: its text, or its files' names. */
export function snippet(m: Message): string {
  return plainText(m.body).trim() || m.attachments.map((a) => a.name).join(", ") || "A message";
}

const FILTER_ICONS: Record<FilterKey, ReactNode> = {
  from: <UserRound />,
  mentions: <AtSign />,
  has: <File />,
  before: <Clock />,
  after: <Clock />,
  during: <Clock />,
};

const HAS_ICONS: Record<string, ReactNode> = { file: <File />, image: <ImagePlus />, video: <Film />, link: <Link /> };

interface Suggestion {
  key: string;
  label: string;
  hint?: string;
  icon: ReactNode;
  /** The search text once it's picked. */
  text: string;
}

/** What to offer under the search box for what's typed so far. */
function suggestionsFor(q: string, people: (SearchPerson & { color?: string; avatar?: string | null })[], browsing: boolean): Suggestion[] {
  const typing = typingFilter(q);
  if (!typing) {
    // Offer the filters when nothing's typed, or when Filters is pressed.
    if (q.trim() && !browsing) return [];
    return FILTERS.map((f) => ({ key: f.key, label: f.label, hint: f.hint, icon: FILTER_ICONS[f.key], text: completeFilter(q, f.key, "") }));
  }
  const v = typing.value.toLowerCase();
  if (typing.key === "from" || typing.key === "mentions") {
    return people
      .filter((p) => p.name.toLowerCase().includes(v))
      .slice(0, 8)
      .map((p) => ({
        key: p.identityId,
        label: p.name,
        icon: <Avatar name={p.name} color={p.color ?? "#8a8f98"} src={p.avatar ?? undefined} size="xs" />,
        text: completeFilter(q, typing.key, p.name),
      }));
  }
  if (typing.key === "has") {
    return HAS.filter((h) => h.word.startsWith(v) || h.label.toLowerCase().includes(v)).map((h) => ({
      key: h.value,
      label: h.label,
      icon: HAS_ICONS[h.value],
      text: completeFilter(q, "has", h.word),
    }));
  }
  return ["today", "yesterday"]
    .filter((d) => d.startsWith(v))
    .map((d) => ({ key: d, label: d === "today" ? "Today" : "Yesterday", hint: "or a date like 2026-12-01", icon: <Clock />, text: completeFilter(q, typing.key, d) }));
}

/** Search in one chat or channel: words and filters. Click a result to see it in the chat. */
export function ChatSearch({ chat, onClose }: { chat: ChatSummary; onClose: () => void }) {
  const profile = useProfile();
  const jump = useUi((s) => s.jumpTo);
  const [q, setQ] = useState("");
  const [focused, setFocused] = useState(true);
  const [active, setActive] = useState(0);
  const [browsing, setBrowsing] = useState(false);
  const [input, setInput] = useState<HTMLInputElement | null>(null);
  const people = useMemo(
    () => [...(profile ? [{ identityId: profile.identityId, name: profile.name, color: profile.color, avatar: profile.avatar }] : []), ...chat.members],
    [profile, chat.members],
  );
  const person = (id: string) => people.find((p) => p.identityId === id);
  const results = useMessageSearch(q, { chatId: chat.id, people });
  const typed = searchReady(q, people);
  const chips = parseSearch(q, people).used;
  const suggestions = focused ? suggestionsFor(q, people, browsing) : [];
  const showSuggestions = suggestions.length > 0;
  useEffect(() => setActive(0), [q]);

  const pick = (s: Suggestion) => {
    setQ(s.text);
    setBrowsing(false);
    input?.focus();
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      if (showSuggestions && q) setFocused(false);
      else onClose();
    } else if (showSuggestions && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      setActive((a) => (a + (e.key === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length);
    } else if (showSuggestions && (e.key === "Enter" || (e.key === "Tab" && typingFilter(q)))) {
      e.preventDefault();
      pick(suggestions[active] ?? suggestions[0]);
    }
  };

  return (
    <motion.div key="search" {...collapse} className="overflow-hidden border-b border-line">
      <div className="flex items-center gap-2 px-4 py-2">
        <Search className="size-4 shrink-0 text-faint" />
        <input
          ref={setInput}
          autoFocus
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setFocused(true);
            setBrowsing(false);
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={onKeyDown}
          placeholder={`Search in ${chat.kind === "group" ? chat.title : (chat.members[0]?.name ?? chat.title)}`}
          aria-label="Search messages"
          role="combobox"
          aria-expanded={showSuggestions}
          aria-controls="search-suggestions"
          aria-activedescendant={showSuggestions ? `search-suggestion-${active}` : undefined}
          className="h-8 min-w-0 flex-1 bg-transparent text-[13.5px] text-fg outline-none placeholder:text-faint"
        />
        <button
          type="button"
          aria-label="Filters"
          aria-pressed={showSuggestions}
          data-tooltip="Filters: who sent it, who it mentions, what it has, when"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (!showSuggestions && q && !/\s$/.test(q)) setQ(`${q} `);
            setBrowsing(!showSuggestions);
            setFocused(true);
            input?.focus();
          }}
          className={cn(
            "flex h-7 items-center gap-1 rounded-lg border px-2 text-[12.5px]",
            showSuggestions ? "border-volt/60 bg-volt-soft text-fg" : "border-line text-muted hover:text-fg",
          )}
        >
          <SlidersHorizontal className="size-3.5" /> Filters
        </button>
        <button
          type="button"
          aria-label="Close search"
          data-tooltip="Close search (Esc)"
          onClick={onClose}
          className="rounded-md p-1 text-faint hover:bg-hover hover:text-fg"
        >
          <X className="size-4" />
        </button>
      </div>
      <AnimatePresence initial={false}>
        {chips.length > 0 && (
          <motion.div key="chips" {...collapse} className="overflow-hidden">
            <div className="flex flex-wrap gap-1.5 px-4 pb-2">
              {chips.map((c) => (
                <span
                  key={c.raw}
                  className="flex h-6 items-center gap-1 rounded-md bg-surface-2 pr-0.5 pl-2 text-[12px] text-fg [&>svg]:size-3.5 [&>svg]:text-muted"
                >
                  {FILTER_ICONS[c.key]}
                  <span className="text-muted">{CHIP_LABEL[c.key]}</span> {c.value}
                  <button
                    type="button"
                    aria-label={`Remove ${CHIP_LABEL[c.key]} ${c.value}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setQ(removeFilter(q, c.raw));
                      input?.focus();
                    }}
                    className="rounded p-0.5 text-faint hover:bg-hover hover:text-fg"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {showSuggestions && (
          <motion.ul
            key="suggestions"
            id="search-suggestions"
            role="listbox"
            aria-label="Filters"
            {...collapse}
            className="overflow-hidden px-2 pb-2"
          >
            {suggestions.map((s, i) => (
              <li
                key={s.key}
                id={`search-suggestion-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(s)}
                className={cn(
                  "flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-[13px] [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted",
                  i === active && "bg-hover",
                )}
              >
                {s.icon}
                <span className="min-w-0 flex-1 truncate text-fg">{s.label}</span>
                {s.hint && <span className="shrink-0 text-[11.5px] text-faint">{s.hint}</span>}
              </li>
            ))}
          </motion.ul>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {typed && !showSuggestions && (
          <motion.div key="results" {...collapse} className="overflow-hidden">
            <ul className="max-h-72 overflow-y-auto px-2 pb-2">
              {results.isFetching && !results.data && (
                <li className="flex justify-center py-3">
                  <Spinner />
                </li>
              )}
              {results.data?.length === 0 && <li className="px-3 py-3 text-[13px] text-faint">No messages match “{q.trim()}”.</li>}
              {results.data?.map((m) => {
                const p = person(m.authorId);
                return (
                  <li key={m.id}>
                    <button
                      type="button"
                      onClick={() => jump({ chatId: m.chatId, id: m.id, sentAt: m.sentAt })}
                      className="flex w-full items-start gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-hover"
                    >
                      <Avatar name={p?.name ?? "Someone"} color={p?.color ?? "#8a8f98"} src={p?.avatar} size="xs" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-2">
                          <span className="truncate text-[12.5px] font-medium">{p?.name ?? "Someone"}</span>
                          <span className="shrink-0 text-[11px] text-faint">{dayLabel(m.sentAt)}</span>
                        </span>
                        <span className="line-clamp-2 text-[12.5px] break-words text-muted">{snippet(m)}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
