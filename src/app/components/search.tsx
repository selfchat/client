/**
 * Searching messages on this device: the search bar in a chat, and the
 * results the Ctrl+K switcher shows. Nothing leaves the device; the index
 * lives in the encrypted database.
 */
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Paperclip, Search, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Avatar, Spinner, cn, collapse } from "@selfchat/ui";
import { api, type ChatSummary, type Message } from "../core/api";
import { useProfile } from "../core/queries";
import { useUi } from "../core/ui-store";
import { dayLabel } from "../lib/format";

export interface SearchOptions {
  chatId?: string | null;
  from?: string | null;
  filesOnly?: boolean;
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

/** Messages matching `query` (at least two letters), newest first. */
export function useMessageSearch(query: string, opts: SearchOptions = {}) {
  const q = useSettled(query.trim());
  return useQuery({
    queryKey: ["search", q, opts.chatId ?? null, opts.from ?? null, !!opts.filesOnly],
    queryFn: () => api.searchMessages(q, opts.chatId ?? null, opts.from ?? null, !!opts.filesOnly),
    enabled: q.length >= 2,
    staleTime: 5_000,
  });
}

/** What a result shows: its text, or its files' names. */
export function snippet(m: Message): string {
  return m.body.trim() || m.attachments.map((a) => a.name).join(", ") || "A message";
}

/** Search in one chat: words, who from, files only. Click a result to see it in the chat. */
export function ChatSearch({ chat, onClose }: { chat: ChatSummary; onClose: () => void }) {
  const profile = useProfile();
  const jump = useUi((s) => s.jumpTo);
  const [q, setQ] = useState("");
  const [from, setFrom] = useState<string>("");
  const [filesOnly, setFilesOnly] = useState(false);
  const results = useMessageSearch(q, { chatId: chat.id, from: from || null, filesOnly });
  const people = [...(profile ? [{ identityId: profile.identityId, name: `${profile.name} (you)`, color: profile.color, avatar: profile.avatar }] : []), ...chat.members];
  const person = (id: string) => people.find((p) => p.identityId === id);
  const typed = q.trim().length >= 2;

  return (
    <motion.div key="search" {...collapse} className="overflow-hidden border-b border-line">
      <div className="flex items-center gap-2 px-4 py-2">
        <Search className="size-4 shrink-0 text-faint" />
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && onClose()}
          placeholder={`Search in ${chat.kind === "group" ? chat.title : (chat.members[0]?.name ?? chat.title)}`}
          aria-label="Search messages"
          className="h-8 min-w-0 flex-1 bg-transparent text-[13.5px] text-fg outline-none placeholder:text-faint"
        />
        {chat.kind === "group" && (
          <select
            aria-label="From"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="h-7 rounded-lg border border-line bg-surface px-1.5 text-[12.5px] text-fg outline-none"
          >
            <option value="">From anyone</option>
            {people.map((p) => (
              <option key={p.identityId} value={p.identityId}>
                From {p.name}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          aria-pressed={filesOnly}
          onClick={() => setFilesOnly((f) => !f)}
          data-tooltip="Only messages with files"
          className={cn(
            "flex h-7 items-center gap-1 rounded-lg border px-2 text-[12.5px]",
            filesOnly ? "border-volt/60 bg-volt-soft text-fg" : "border-line text-muted hover:text-fg",
          )}
        >
          <Paperclip className="size-3.5" /> Files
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
        {typed && (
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
