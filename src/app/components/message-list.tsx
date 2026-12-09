import { useRef } from "react";
import { CallRow } from "./call";
import { ChatMessage, type Person } from "./message";
import { messageKey, useAppState } from "../core/queries";
import type { Message } from "../core/api";
import { dayLabel, isSameDay } from "../lib/format";

// Messages from the same person within this gap are grouped.
const GROUP_MS = 5 * 60 * 1000;

/**
 * A row the browser skips drawing while it's off screen, sized from its
 * last drawn height (or a guess until then). The row under the pointer or
 * holding focus is drawn in full, so its toolbar and menus aren't cut off.
 */
const ROW =
  "[content-visibility:auto] [contain-intrinsic-block-size:auto_64px] hover:[content-visibility:visible] focus-within:[content-visibility:visible]";


/** The messages of a chat or channel: day dividers, grouped runs and the unread divider. */
export function MessageList({
  messages,
  unreadAfter,
  me,
  people,
  editing,
  onEdit,
  onReply,
  onForward,
  onInfo,
  onJump,
  onPin,
  onReport,
  moderator,
  canCall,
  quiet,
}: {
  messages: Message[];
  /** Messages from others after this are new: a divider goes before the first. */
  unreadAfter: number | null;
  me: string;
  people: Map<string, Person>;
  editing: string | null;
  onEdit: (id: string, on: boolean) => void;
  onReply: (m: Message) => void;
  onForward: (m: Message) => void;
  /** Opens Message info for one of your messages; missing where it isn't shown. */
  onInfo?: (m: Message) => void;
  onJump: (id: string) => void;
  /** Missing when you may not pin here. */
  onPin?: (id: string, on: boolean) => void;
  /** Reports a message to a community's moderators; missing elsewhere. */
  onReport?: (m: Message) => void;
  moderator: boolean;
  /** "Call back" works from call records. */
  canCall: boolean;
  /** A friend request: no links, previews or files. */
  quiet: boolean;
}) {
  const mineColor = useAppState().data?.settings.myMessagesColor ?? null;
  // Messages already here when the chat opened stay still; new ones slide in.
  const shown = useRef<{ chat: string; ids: Set<string> } | null>(null);
  const chat = messages[0]?.chatId ?? "";
  if (!shown.current || shown.current.chat !== chat) shown.current = { chat, ids: new Set(messages.map((m) => m.id)) };
  const initial = shown.current.ids;
  const firstUnread = unreadAfter === null ? undefined : messages.find((m) => !m.mine && m.sentAt > unreadAfter)?.id;
  return (
    <>
      {messages.map((m, i) => {
        const prev = messages[i - 1];
        const newDay = !prev || !isSameDay(prev.sentAt, m.sentAt);
        const continued =
          !newDay && prev?.authorId === m.authorId && prev.mine === m.mine && m.sentAt - prev.sentAt < GROUP_MS;
        const author = people.get(m.mine ? me : m.authorId) ?? { name: "Someone", color: "#6c7168", avatar: null };
        return (
          // The key it had while sending, so the row stays put when it's confirmed.
          // Rows off screen aren't drawn (ROW): long chats scroll smoothly,
          // and every message stays in the page for jumping and finding.
          <div key={messageKey(m.id)} data-row className={ROW}>
            {newDay && (
              <div className="my-3 flex items-center gap-3 px-4 text-[11.5px] text-faint">
                <span className="h-px flex-1 bg-line" />
                {dayLabel(m.sentAt)}
                <span className="h-px flex-1 bg-line" />
              </div>
            )}
            {m.id === firstUnread && (
              <div data-unread-divider className="my-2 flex items-center gap-3 px-4 text-[11.5px] font-medium text-danger">
                <span className="h-px flex-1 bg-danger/40" />
                New messages
                <span className="h-px flex-1 bg-danger/40" />
              </div>
            )}
            {m.call ? (
              <CallRow m={m} fresh={!initial.has(m.id)} canCall={canCall} />
            ) : (
            <ChatMessage
              m={m}
              author={author}
              me={me}
              people={people}
              continued={continued}
              editing={editing === m.id}
              onEdit={(on) => onEdit(m.id, on)}
              onReply={() => onReply(m)}
              onForward={() => onForward(m)}
              onInfo={onInfo && m.mine ? () => onInfo(m) : undefined}
              onJump={onJump}
              onPin={onPin && ((on) => onPin(m.id, on))}
              onReport={onReport && (() => onReport(m))}
              // Yours fade in from the moment you send; the real message
              // keeps the row (and its animation) of the one on its way.
              fresh={!initial.has(m.id) && (!m.mine || messageKey(m.id).startsWith("local-"))}
              moderator={moderator}
              quiet={quiet}
              mineColor={mineColor}
            />
            )}
          </div>
        );
      })}
    </>
  );
}

/** Scrolls to a message and flashes it. */
export function jumpTo(id: string) {
  const el = document.getElementById(`msg-${id}`);
  if (!el) return;
  const box = el.closest<HTMLElement>("[data-chat-scroller]");
  const far = box && Math.abs(el.getBoundingClientRect().top - box.getBoundingClientRect().top) > box.clientHeight * 2;
  if (!far) el.scrollIntoView({ behavior: "smooth", block: "center" });
  else {
    // Rows on the way haven't been drawn, so their heights are guesses:
    // go straight there, then again as the rows around it are drawn.
    el.scrollIntoView({ block: "center" });
    let tries = 0;
    const settle = () => {
      const was = el.getBoundingClientRect().top;
      el.scrollIntoView({ block: "center" });
      if (++tries < 6 && Math.abs(el.getBoundingClientRect().top - was) > 1) setTimeout(settle, 40);
    };
    setTimeout(settle, 40);
  }
  el.classList.add("bg-volt-soft");
  setTimeout(() => el.classList.remove("bg-volt-soft"), 1200);
}
