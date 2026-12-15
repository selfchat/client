import { memo, useRef, type CSSProperties } from "react";
import { CallRow } from "./call";
import { ChatMessage, type Person } from "./message";
import { messageKey, useAppState } from "../core/queries";
import type { Message } from "../core/api";
import { dayLabel, isSameDay } from "../lib/format";
import { messageGroups, type MessageGroup } from "../lib/message-groups";

// Messages from the same person within this gap are grouped.
const GROUP_MS = 5 * 60 * 1000;

/**
 * A row the browser skips drawing while it's off screen, sized from its
 * last drawn height (or a guess until then). The row under the pointer or
 * holding focus is drawn in full, so its toolbar and menus aren't cut off;
 * `flow-root` keeps its margins inside it then too, or it would jump.
 */
const ROW =
  "flow-root [content-visibility:auto] [contain-intrinsic-block-size:auto_60px] hover:[content-visibility:visible] focus-within:[content-visibility:visible]";

/**
 * The same for a group of rows, so the browser doesn't go through thousands
 * of them on every frame. `data-near` (chat-scroll) opens one a little
 * before its rows are drawn.
 */
const GROUP =
  "data-near:[content-visibility:visible] [content-visibility:auto] [contain-intrinsic-block-size:auto_var(--guess)] hover:[content-visibility:visible] focus-within:[content-visibility:visible]";

type MessageListProps = Parameters<typeof Messages>[0];

/**
 * The messages of a chat or channel, gone through again only when what they
 * show changes, not on every letter typed in the message box: that gets slow
 * with thousands loaded. As in ChatMessage, a newer copy of a callback
 * doesn't change what it does.
 */
export const MessageList = memo(
  Messages,
  (a: MessageListProps, b: MessageListProps) =>
    a.messages === b.messages && a.unreadAfter === b.unreadAfter && sameRest(a, b),
);

type Rest = Omit<MessageListProps, "messages" | "unreadAfter">;
function sameRest(a: Rest, b: Rest): boolean {
  return (
    a.me === b.me &&
    a.people === b.people &&
    a.editing === b.editing &&
    !!a.onInfo === !!b.onInfo &&
    !!a.onPin === !!b.onPin &&
    !!a.onReport === !!b.onReport &&
    a.moderator === b.moderator &&
    a.canCall === b.canCall &&
    a.quiet === b.quiet
  );
}

const SHOWN = ["name", "color", "nameColor", "avatar", "ignored", "communityOwner"] as const satisfies readonly (keyof Person)[];

/**
 * The people in the chat, the same map until something messages show of them
 * changes: someone coming online or typing would draw every message again.
 */
function useSamePeople(people: Map<string, Person>): Map<string, Person> {
  const kept = useRef(people);
  const was = kept.current;
  const same =
    was.size === people.size &&
    [...people].every(([id, p]) => {
      const old = was.get(id);
      return !!old && SHOWN.every((k) => old[k] === p[k]);
    });
  if (!same) kept.current = people;
  return kept.current;
}

/** The messages in groups, each gone through again only when something in it changes. */
function Messages({ messages, unreadAfter, editing, people: latest, ...rest }: {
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
  const shown = useRef<{ chat: string; ids: Set<string>; groups: MessageGroup<Message>[] } | null>(null);
  const chat = messages[0]?.chatId ?? "";
  if (!shown.current || shown.current.chat !== chat) shown.current = { chat, ids: new Set(messages.map((m) => m.id)), groups: [] };
  const initial = shown.current.ids;
  // Older ones you scrolled back to were here too.
  for (const m of messages.slice(0, Math.max(0, messages.findIndex((m) => initial.has(m.id))))) initial.add(m.id);
  const people = useSamePeople(latest);
  const groups = (shown.current.groups = messageGroups(shown.current.groups, messages, messageKey));
  const firstUnread = unreadAfter === null ? undefined : messages.find((m) => !m.mine && m.sentAt > unreadAfter)?.id;
  const within = (g: MessageGroup<Message>, id: string | null | undefined) => (id && g.messages.some((m) => m.id === id) ? id : null);
  return (
    <>
      {groups.map((g, i) => (
        <Group
          key={g.key}
          {...rest}
          people={people}
          messages={g.messages}
          before={groups[i - 1]?.messages.at(-1)}
          initial={initial}
          firstUnread={within(g, firstUnread)}
          editing={within(g, editing)}
          mineColor={mineColor}
        />
      ))}
    </>
  );
}

type GroupProps = Omit<MessageListProps, "unreadAfter"> & {
  /** The message above the group's first. */
  before?: Message;
  /** Messages that were here when the chat opened. */
  initial: Set<string>;
  firstUnread: string | null;
  mineColor: string | null;
};

/** Day dividers, grouped runs, the unread divider and the messages. */
const Group = memo(
  function Group({ messages, before, initial, firstUnread, me, people, editing, onEdit, onReply, onForward, onInfo, onJump, onPin, onReport, moderator, canCall, quiet, mineColor }: GroupProps) {
    return (
      <div data-row-group className={GROUP} style={{ "--guess": `${messages.length * 60}px` } as CSSProperties}>
        {messages.map((m, i) => {
          const prev = messages[i - 1] ?? before;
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
      </div>
    );
  },
  (a: GroupProps, b: GroupProps) =>
    a.messages === b.messages &&
    a.before === b.before &&
    a.firstUnread === b.firstUnread &&
    a.initial === b.initial &&
    a.mineColor === b.mineColor &&
    sameRest(a, b),
);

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
