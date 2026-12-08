import { forwardRef, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, CheckCheck, Clock, AlertCircle, SendHorizontal } from "./icons";
import { AnimatePresence, motion } from "motion/react";
import { Avatar } from "./avatar";
import { collapse, popUp } from "./motion";
import { EmojiText, isEmojiOnly } from "./emoji-text";
import { cn } from "./cn";

/** A community (or Direct messages) in the titlebar. */
export function CommunityTab({
  label,
  icon,
  active,
  unread,
  onClick,
}: {
  label: string;
  icon?: ReactNode;
  active?: boolean;
  unread?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      aria-label={label}
      className={cn(
        "relative inline-flex h-8 items-center gap-2 rounded-[10px] px-3 text-[13px] transition-colors max-md:px-2.5",
        active ? "bg-surface-2 text-fg" : "text-muted hover:bg-hover hover:text-fg",
      )}
    >
      {icon}
      {/* A phone shows the icon only. */}
      <span className="max-w-36 truncate max-md:hidden">{label}</span>
      {unread && !active && <span className="size-1.5 rounded-full bg-volt" aria-label="Unread" />}
    </button>
  );
}

/** A channel or DM in the left pane. Channels get a type icon instead of #. */
export function RoomRow({
  title,
  subtitle,
  avatar,
  leading,
  icon,
  active,
  unread = 0,
  bold,
  faint,
  trailing,
  action,
  hoverAction,
  onClick,
  onContextMenu,
}: {
  title: string;
  subtitle?: ReactNode;
  avatar?: { name: string; color: string };
  /** Replaces the avatar, e.g. with a group avatar. */
  leading?: ReactNode;
  icon?: ReactNode;
  active?: boolean;
  /** A count badge: unread messages, or mentions in a community channel. */
  unread?: number;
  /** Bold title without a count (a community channel with something new in it). */
  bold?: boolean;
  /** A quieter title (a muted channel). */
  faint?: boolean;
  trailing?: ReactNode;
  /** A button of its own beside the row (a row is itself a button, so it can't hold one), like Join. */
  action?: ReactNode;
  /** Buttons that show beside the row while it's hovered or focused (a channel's Invite and Settings). */
  hoverAction?: ReactNode;
  onClick?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}) {
  const row = (
    <button
      type="button"
      onClick={onClick}
      onContextMenu={onContextMenu}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group flex w-full items-center gap-2.5 rounded-[10px] px-2 py-1.5 text-left transition-colors",
        active ? "bg-surface-2" : "hover:bg-hover",
        action && "pr-[4.5rem]",
        hoverAction && "group-hover/room:pr-16 group-focus-within/room:pr-16 group-hover/room:bg-hover",
      )}
    >
      {leading ? (
        leading
      ) : avatar ? (
        <Avatar name={avatar.name} color={avatar.color} size={subtitle ? "md" : "sm"} />
      ) : (
        <span className="flex size-5 items-center justify-center text-faint [&_svg]:size-4">{icon}</span>
      )}
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate text-[14px]",
            active || unread > 0 || bold ? "font-medium text-fg" : faint ? "text-faint group-hover:text-muted" : "text-muted group-hover:text-fg",
            faint && !active && "opacity-80",
          )}
        >
          {title}
        </span>
        {subtitle && <span className="block truncate text-[12.5px] text-faint">{subtitle}</span>}
      </span>
      {trailing}
      {unread > 0 && (
        <span className="min-w-5 rounded-full bg-volt px-1.5 text-center text-[11px] font-semibold text-on-volt">
          {unread > 99 ? "99+" : unread}
        </span>
      )}
    </button>
  );
  if (hoverAction) {
    return (
      <div className="group/room relative">
        {row}
        <div className="absolute top-1/2 right-1.5 flex -translate-y-1/2 opacity-0 group-focus-within/room:opacity-100 group-hover/room:opacity-100 pointer-coarse:hidden">
          {hoverAction}
        </div>
      </div>
    );
  }
  if (!action) return row;
  return (
    <div className="relative">
      {row}
      <div className="absolute top-1/2 right-2 -translate-y-1/2">{action}</div>
    </div>
  );
}

export type DeliveryStatus = "waiting" | "stored" | "delivered" | "read" | "failed";

const statusText: Record<DeliveryStatus, string> = {
  waiting: "Not sent yet",
  stored: "Sent",
  delivered: "Delivered",
  read: "Read",
  failed: "Not sent",
};

/**
 * Clock: not sent yet. One tick: sent (waiting in their mailbox). Two
 * ticks: delivered to their device. Two coloured ticks: read.
 */
/** What each tick means, for screen readers. */
const TICK_TEXT: Record<DeliveryStatus, string> = {
  waiting: "Waiting",
  stored: "Sent",
  delivered: "Delivered",
  read: "Read",
  failed: "Not sent",
};

export function StatusIcon({ status, className }: { status: DeliveryStatus; className?: string }) {
  const cls = cn("size-3.5", className);
  const label = { role: "img", "aria-label": TICK_TEXT[status] } as const;
  if (status === "waiting") return <Clock className={cls} {...label} />;
  if (status === "stored") return <Check className={cls} {...label} />;
  if (status === "delivered") return <CheckCheck className={cls} {...label} />;
  if (status === "read") return <CheckCheck className={cn(cls, "text-volt-text")} {...label} />;
  return <AlertCircle className={cn(cls, "text-danger")} {...label} />;
}

export function MessageItem({
  author,
  color,
  avatar,
  time,
  body,
  status,
  continued,
}: {
  author: string;
  color: string;
  avatar?: string | null;
  time: string;
  body: string;
  /** Only for your own messages: "Waiting", then "Delivered". */
  status?: DeliveryStatus;
  /** Same author as the message above: no avatar or name. */
  continued?: boolean;
}) {
  return (
    <div className={cn("group flex gap-3 rounded-lg px-4 hover:bg-hover/60", continued ? "py-0.5" : "mt-2 pt-1.5 pb-0.5")}>
      <div className="w-9 shrink-0">
        {!continued && <Avatar name={author} color={color} src={avatar} />}
      </div>
      <div className="min-w-0 flex-1">
        {!continued && (
          <div className="flex items-baseline gap-2">
            <span className="font-medium text-fg">{author}</span>
            <span className="text-[11.5px] text-faint">{time}</span>
          </div>
        )}
        <p
          data-selectable
          className={cn("whitespace-pre-wrap break-words leading-relaxed text-fg/90", isEmojiOnly(body) && "emoji-only py-0.5")}
        >
          <EmojiText text={body} />
        </p>
        {status && (
          <span
            className={cn(
              "mt-0.5 inline-flex items-center gap-1 text-[11.5px] text-faint",
              status === "failed" && "text-danger",
            )}
          >
            <StatusIcon status={status} />
            <span className="sr-only sm:not-sr-only">{statusText[status]}</span>
          </span>
        )}
      </div>
    </div>
  );
}

/** "Bob is typing", with three moving dots. */
export function TypingLine({ names }: { names: string[] }) {
  return (
    <AnimatePresence initial={false}>
      {names.length > 0 && (
        <motion.div key="typing" {...collapse} className="overflow-hidden">
          <TypingText names={names} />
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function TypingText({ names }: { names: string[] }) {
  const who =
    names.length === 1
      ? `${names[0]} is typing`
      : names.length === 2
        ? `${names[0]} and ${names[1]} are typing`
        : "Several people are typing";
  return (
    <div className="flex items-center gap-2 px-5 pb-1 text-[12.5px] text-muted" aria-live="polite">
      <span className="flex gap-[3px]" aria-hidden>
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="size-1.5 animate-bounce rounded-full bg-muted motion-reduce:animate-none"
            style={{ animationDelay: `${i * 150}ms`, animationDuration: "1s" }}
          />
        ))}
      </span>
      {who}
    </div>
  );
}

/** Sends "typing" at most this often while you type. */
const TYPING_EVERY_MS = 3000;
/** Counts as stopped after this long without a key. */
const TYPING_IDLE_MS = 4000;

/** Someone you can @-mention. */
export interface Mentionable {
  id: string;
  name: string;
  color: string;
  avatar?: string | null;
}

/** The "@query" just before the cursor, if any. */
function mentionQuery(text: string, cursor: number): { start: number; query: string } | null {
  const m = /(^|\s)@([^\s@]{0,30})$/u.exec(text.slice(0, cursor));
  return m ? { start: cursor - m[2]!.length - 1, query: m[2]! } : null;
}

/**
 * Enter sends, Shift+Enter adds a line. Typing @ suggests people to
 * mention; Up on an empty box edits your last message.
 */
export const Composer = forwardRef<
  HTMLTextAreaElement,
  {
    placeholder: string;
    onSend: (text: string) => void;
    disabled?: boolean;
    footer?: ReactNode;
    /** Shown inside the box, above the text: replying to, files to send. */
    above?: ReactNode;
    /** Send is allowed with no text (e.g. files are attached). */
    canSendEmpty?: boolean;
    /** Called when you start and stop typing. */
    onTyping?: (typing: boolean) => void;
    /** Extra buttons next to Send, given a way to insert text at the cursor. */
    tools?: (insert: (text: string) => void) => ReactNode;
    /** The button on the left (attach). */
    leading?: ReactNode;
    /** People to suggest after @. */
    people?: Mentionable[];
    /** Pictures or files pasted into the box. */
    onPasteFiles?: (files: File[]) => void;
    /** Up arrow in an empty box. */
    onEditLast?: () => void;
    /** Escape in the box (e.g. stop replying). */
    onEscape?: () => void;
    /** Text to start with (a saved draft). Read once: give the box a new `key` to start over. */
    initialText?: string;
    /** Called whenever the text changes, to keep it as a draft. */
    onTextChange?: (text: string) => void;
  }
>(
  (
    { placeholder, onSend, disabled, footer, above, canSendEmpty, onTyping, tools, leading, people, onPasteFiles, onEditLast, onEscape, initialText, onTextChange },
    ref,
  ) => {
    const [text, setText] = useState(initialText ?? "");
    const onTextRef = useRef(onTextChange);
    onTextRef.current = onTextChange;
    // Braces: an effect may only return a clean-up function.
    useEffect(() => {
      onTextRef.current?.(text);
    }, [text]);
    const [cursor, setCursor] = useState(0);
    const [pick, setPick] = useState(0);
    const [dismissed, setDismissed] = useState<number | null>(null);
    const inner = useRef<HTMLTextAreaElement | null>(null);
    const typing = useRef({ active: false, sentAt: 0, idle: 0 as ReturnType<typeof setTimeout> | 0 });
    const onTypingRef = useRef(onTyping);
    onTypingRef.current = onTyping;

    const stopTyping = () => {
      const t = typing.current;
      if (t.idle) clearTimeout(t.idle);
      t.idle = 0;
      if (t.active) {
        t.active = false;
        t.sentAt = 0;
        onTypingRef.current?.(false);
      }
    };

    const noteTyping = (value: string) => {
      if (!onTypingRef.current) return;
      if (!value.trim()) return stopTyping();
      const t = typing.current;
      const now = Date.now();
      if (!t.active || now - t.sentAt > TYPING_EVERY_MS) {
        t.active = true;
        t.sentAt = now;
        onTypingRef.current(true);
      }
      if (t.idle) clearTimeout(t.idle);
      t.idle = setTimeout(stopTyping, TYPING_IDLE_MS);
    };

    // Stop when leaving the chat.
    useEffect(() => stopTyping, []);

    useLayoutEffect(() => {
      const el = inner.current;
      if (!el) return;
      el.style.height = "0px";
      el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
    }, [text]);

    const replaceRange = (start: number, end: number, piece: string) => {
      const el = inner.current;
      const next = text.slice(0, start) + piece + text.slice(end);
      setText(next);
      noteTyping(next);
      const at = start + piece.length;
      setCursor(at);
      requestAnimationFrame(() => {
        if (!el) return;
        el.focus();
        el.selectionStart = el.selectionEnd = at;
      });
    };

    /** Wraps the selection in a formatting mark (`**` bold, `*` italic), or unwraps it if it's already wrapped. */
    const wrap = (mark: string) => {
      const el = inner.current;
      if (!el) return;
      const [s, e] = [el.selectionStart, el.selectionEnd];
      const before = text.slice(0, s);
      const after = text.slice(e);
      // Italic inside bold isn't wrapped in italic yet.
      const wrapped = before.endsWith(mark) && after.startsWith(mark) && !(mark === "*" && before.endsWith("**") && !before.endsWith("***"));
      const next = wrapped
        ? before.slice(0, -mark.length) + text.slice(s, e) + after.slice(mark.length)
        : before + mark + text.slice(s, e) + mark + after;
      const shift = wrapped ? -mark.length : mark.length;
      pendingSelection.current = [s + shift, e + shift];
      setText(next);
      noteTyping(next);
      setCursor(e + shift);
    };
    // Puts the selection back once the wrapped text is in the box.
    const pendingSelection = useRef<[number, number] | null>(null);
    useLayoutEffect(() => {
      const el = inner.current;
      const sel = pendingSelection.current;
      if (!el || !sel) return;
      pendingSelection.current = null;
      el.focus();
      el.setSelectionRange(sel[0], sel[1]);
    }, [text]);
    const wrapRef = useRef(wrap);
    wrapRef.current = wrap;
    // The Mac menu bar's Bold and Italic reach the focused message bar this way.
    useEffect(() => {
      const el = inner.current;
      if (!el) return;
      const onFormat = (ev: Event) => wrapRef.current((ev as CustomEvent<string>).detail);
      el.addEventListener("selfchat:format", onFormat);
      return () => el.removeEventListener("selfchat:format", onFormat);
    }, []);

    const insert = (piece: string) => {
      const el = inner.current;
      replaceRange(el?.selectionStart ?? text.length, el?.selectionEnd ?? text.length, piece);
    };

    // @mention suggestions.
    const mq = people?.length ? mentionQuery(text, cursor) : null;
    const q = mq?.query.toLowerCase() ?? "";
    const matches =
      mq && dismissed !== mq.start
        ? people!
            .filter((p) => p.name.toLowerCase().includes(q))
            .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)))
            .slice(0, 6)
        : [];
    const choose = (p: Mentionable) => {
      if (!mq) return;
      replaceRange(mq.start, cursor, `@${p.name} `);
      setPick(0);
    };

    const send = () => {
      const t = text.trim();
      if ((!t && !canSendEmpty) || disabled) return;
      onSend(t);
      setText("");
      setCursor(0);
      stopTyping();
    };

    const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (matches.length > 0) {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          setPick((i) => (i + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
          return;
        }
        if (e.key === "Enter" || e.key === "Tab") {
          e.preventDefault();
          choose(matches[Math.min(pick, matches.length - 1)]!);
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setDismissed(mq!.start);
          return;
        }
      }
      const mark = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey ? { b: "**", i: "*" }[e.key.toLowerCase()] : undefined;
      if (mark) {
        e.preventDefault();
        wrap(mark);
      } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        send();
      } else if (e.key === "ArrowUp" && !text && onEditLast) {
        e.preventDefault();
        onEditLast();
      } else if (e.key === "Escape" && onEscape) {
        onEscape();
      }
    };

    return (
      <div className="relative px-2 pt-1 pb-2">
        <AnimatePresence>
        {matches.length > 0 && (
          <motion.div
            {...popUp}
            role="listbox"
            aria-label="People to mention"
            className="absolute right-2 bottom-full left-2 z-30 mb-1 rounded-xl border border-line bg-surface p-1 shadow-pane"
          >
            <div className="px-2 pt-1 pb-1.5 text-[11.5px] text-faint">Mention</div>
            {matches.map((p, i) => (
              <button
                key={p.id}
                type="button"
                role="option"
                aria-selected={i === pick}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => choose(p)}
                onMouseEnter={() => setPick(i)}
                className={cn("flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left", i === pick && "bg-hover")}
              >
                <Avatar name={p.name} color={p.color} src={p.avatar} size="xs" />
                <span className="text-[13.5px] text-fg">{p.name}</span>
              </button>
            ))}
          </motion.div>
        )}
        </AnimatePresence>
        {/* Its own surface and a thin edge, so it reads as the place to type
            without standing out from the theme: slim, and close to the
            pane's edges. The edge lights up in your accent once you start
            typing, not just because the box has focus: it's focused as soon
            as a chat opens, before you've touched it. */}
        <div
          className={cn(
            "rounded-xl border bg-composer transition-[border-color,box-shadow] duration-150",
            text ? "border-volt/60 ring-2 ring-volt/10" : "border-composer-edge",
          )}
        >
          {above}
          <div className="flex items-end gap-1 px-1.5 py-1">
            {leading}
            <textarea
              ref={(el) => {
                inner.current = el;
                if (typeof ref === "function") ref(el);
                else if (ref) ref.current = el;
              }}
              rows={1}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setCursor(e.target.selectionStart);
                setPick(0);
                noteTyping(e.target.value);
              }}
              onSelect={(e) => setCursor(e.currentTarget.selectionStart)}
              onKeyDown={onKeyDown}
              onBlur={stopTyping}
              onPaste={(e) => {
                const files = Array.from(e.clipboardData.files);
                if (files.length && onPasteFiles) {
                  e.preventDefault();
                  onPasteFiles(files);
                }
              }}
              placeholder={placeholder}
              disabled={disabled}
              className="max-h-[240px] min-h-9 flex-1 resize-none bg-transparent px-1 py-[7px] text-[15px] leading-[22px] text-fg outline-none placeholder:text-muted"
            />
            {tools?.(insert)}
            <button
              type="button"
              aria-label="Send"
              data-tooltip="Send (Enter)"
              onClick={send}
              disabled={(!text.trim() && !canSendEmpty) || disabled}
              className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-volt text-on-volt transition-opacity hover:bg-volt-hover disabled:opacity-30"
            >
              <SendHorizontal className="size-[18px]" />
            </button>
          </div>
        </div>
        {footer && <div className="mt-1 px-1.5 text-[12px] text-faint">{footer}</div>}
      </div>
    );
  },
);
Composer.displayName = "Composer";
