/**
 * Pinned messages, the same in a chat's details and a community channel's
 * Pinned panel: searchable once there are a few, click one to see it in
 * the conversation, and Unpin for people who can pin. Also the pin button
 * for a header, with how many are pinned.
 */
import { useState, type Ref } from "react";
import { plainText } from "../lib/markdown";
import { AnimatePresence, motion } from "motion/react";
import { Pin, PinOff, Search } from "@selfchat/ui/icons";
import { Avatar, Button, collapse, pop } from "@selfchat/ui";
import type { PinnedMessage } from "../core/api";
import { dayLabel, longDate } from "../lib/format";
import { jumpTo } from "./message-list";
import type { Person } from "./message";

export function PinnedList({
  pins,
  person,
  me,
  canPin,
  onUnpin,
  searchRef,
}: {
  pins: PinnedMessage[];
  /** Who an identity is, for names and avatars. */
  person: (id: string) => Person;
  /** Your identity, so your own pins say "you". */
  me: string | undefined;
  canPin: boolean;
  onUnpin: (messageId: string) => void;
  searchRef?: Ref<HTMLInputElement>;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = q
    ? pins.filter(({ message: m }) => `${m.body} ${m.attachments.map((a) => a.name).join(" ")}`.toLowerCase().includes(q))
    : pins;
  return (
    <>
      {pins.length > 2 && (
        <label className="mt-2 flex h-8 items-center gap-2 rounded-lg border border-line bg-surface px-2.5 focus-within:border-line-strong">
          <Search className="size-3.5 shrink-0 text-faint" />
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            placeholder="Search pinned"
            aria-label="Search pinned messages"
            className="min-w-0 flex-1 bg-transparent text-[12.5px] text-fg outline-none placeholder:text-faint"
          />
        </label>
      )}
      {q && shown.length === 0 ? (
        <p className="mt-1.5 text-[12.5px] text-faint">No pinned messages match that.</p>
      ) : pins.length === 0 ? (
        <p className="mt-1.5 text-[12.5px] text-faint">{canPin ? "Pin a message from its menu to keep it here." : "Nothing pinned yet"}</p>
      ) : (
        <ul className="mt-2 flex flex-col gap-1.5">
          <AnimatePresence initial={false}>
            {shown.map(({ message: m, pinnedBy, pinnedAt }) => {
              const author = person(m.authorId);
              const text = plainText(m.body).trim() || m.attachments[0]?.name || "A message";
              return (
                <motion.li key={m.id} layout {...collapse} className="group/pin relative">
                  <button
                    type="button"
                    onClick={() => jumpTo(m.id)}
                    data-tooltip={`Pinned by ${pinnedBy === me ? "you" : person(pinnedBy).name}, ${longDate(pinnedAt)}`}
                    className="flex w-full gap-2.5 rounded-lg border border-line bg-surface px-2.5 py-2 text-left hover:border-line-strong"
                  >
                    <Avatar name={author.name} color={author.color} src={author.avatar} size="xs" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-1.5 pr-5">
                        <span className="truncate text-[12.5px] font-medium text-fg">{author.name}</span>
                        <span className="shrink-0 text-[11px] text-faint">{dayLabel(m.sentAt)}</span>
                      </span>
                      <span className="line-clamp-2 text-[12.5px] break-words text-muted">{text}</span>
                    </span>
                  </button>
                  {canPin && (
                    <button
                      type="button"
                      aria-label="Unpin"
                      data-tooltip="Unpin"
                      onClick={() => onUnpin(m.id)}
                      className="absolute top-1.5 right-1.5 hidden size-6 items-center justify-center rounded-md text-faint group-hover/pin:flex hover:bg-hover hover:text-fg"
                    >
                      <PinOff className="size-3.5" />
                    </button>
                  )}
                </motion.li>
              );
            })}
          </AnimatePresence>
        </ul>
      )}
    </>
  );
}

/** The pin in a header, with how many messages are pinned. */
export function PinsButton({ count, pressed, onClick }: { count: number; pressed?: boolean; onClick: () => void }) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={count ? `Pinned messages, ${count}` : "Pinned messages"}
      aria-pressed={pressed}
      data-tooltip="Pinned messages"
      data-tooltip-side="bottom"
      onClick={onClick}
      className={pressed ? "relative bg-hover text-fg" : "relative"}
    >
      <Pin />
      <AnimatePresence>
        {count > 0 && (
          <motion.span
            key="count"
            {...pop}
            className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-volt px-1 text-[10px] font-semibold text-on-volt"
          >
            {count}
          </motion.span>
        )}
      </AnimatePresence>
    </Button>
  );
}
