import { useMenuPosition } from "./menu-position";
import { forwardRef, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, CheckCheck, Clock, AlertCircle, SendHorizontal, Bold, Italic, Strikethrough, Code, EyeOff } from "./icons";
import { AnimatePresence, motion } from "motion/react";
import { Avatar } from "./avatar";
import { CountBadge } from "./bits";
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
        active ? "selected" : "hover:bg-hover",
        action && "pr-[5.5rem]",
        hoverAction && "group-hover/room:pr-16 group-has-[:focus-visible]/room:pr-16 group-hover/room:bg-hover",
      )}
    >
      {leading ? (
        leading
      ) : avatar ? (
        <Avatar name={avatar.name} color={avatar.color} size={subtitle ? "md" : "sm"} />
      ) : (
        <span className={cn("flex size-5 items-center justify-center [&_svg]:size-4", active ? "text-volt-text" : bold || unread > 0 ? "text-muted" : "text-faint")}>{icon}</span>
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
      {/* The hover buttons take this place, so nothing slides aside for them. */}
      <span
        className={cn(
          "relative flex shrink-0 items-center gap-2.5 empty:hidden",
          hoverAction && "pointer-fine:group-hover/room:hidden pointer-fine:group-has-[:focus-visible]/room:hidden",
        )}
      >
        {trailing}
        <CountBadge count={unread} />
      </span>
    </button>
  );
  if (hoverAction) {
    return (
      <div className="group/room relative">
        {row}
        <div className="absolute top-1/2 right-1.5 flex -translate-y-1/2 opacity-0 group-has-[:focus-visible]/room:opacity-100 group-hover/room:opacity-100 pointer-coarse:hidden">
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

/** How a piece of typed text looks while you type (see the app's live-format.ts). */
export interface FormatPiece {
  text: string;
  look: string[];
}

/** An emoji suggested for a `:name` being typed. */
export interface EmojiSuggestion {
  emoji: string;
  /** Its short name, without colons. */
  name: string;
  /** A community's own emoji: its picture, shown instead of `emoji`. */
  picture?: string;
}

/** The ":name" just before the cursor, if any: two letters at least. */
function emojiQuery(text: string, cursor: number): { start: number; query: string } | null {
  const m = /(^|\s):([a-z0-9_+-]{2,30})$/i.exec(text.slice(0, cursor));
  return m ? { start: cursor - m[2]!.length - 1, query: m[2]! } : null;
}

/** Each look's classes. None changes a letter's width, so the text lines up with the caret. */
const LOOK_CLASS: Record<string, string> = {
  mark: "text-faint",
  bold: "[-webkit-text-stroke:0.55px_currentColor]",
  italic: "italic",
  underline: "underline underline-offset-2",
  strike: "line-through",
  code: "rounded-[4px] bg-fg/10",
  spoiler: "rounded-[4px] bg-fg/15",
  heading: "[-webkit-text-stroke:0.55px_currentColor]",
  quote: "text-muted",
};

/** The selection bar's buttons: what they add around the selected text. */
const FORMATS = [
  { mark: "**", label: "Bold", keys: "Ctrl+B", Icon: Bold },
  { mark: "*", label: "Italic", keys: "Ctrl+I", Icon: Italic },
  { mark: "~~", label: "Strikethrough", Icon: Strikethrough },
  { mark: "`", label: "Code", Icon: Code },
  { mark: "||", label: "Spoiler", Icon: EyeOff },
] as const;

/** The "@query" just before the cursor, if any. */
function mentionQuery(text: string, cursor: number): { start: number; query: string } | null {
  const m = /(^|\s)@([^\s@]{0,30})$/u.exec(text.slice(0, cursor));
  return m ? { start: cursor - m[2]!.length - 1, query: m[2]! } : null;
}

/**
 * Enter sends, Shift+Enter adds a line. Typing @ suggests people to
 * mention, and :name suggests emoji; Up on an empty box edits your last
 * message. With `format`, what you type shows formatted as you type it
 * (drawn behind the box, which keeps the caret and selection), and
 * selecting text offers formatting buttons.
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
    /** Cuts the text into formatted pieces, to show formatting while typing. */
    format?: (text: string) => FormatPiece[];
    /** Emoji for a `:name` being typed, and a note when one is picked. */
    emoji?: { preload?: () => void; resolve?: (name: string) => string | undefined; find: (query: string) => EmojiSuggestion[]; picked?: (emoji: string) => void };
  }
>(
  (
    {
      placeholder,
      onSend,
      disabled,
      footer,
      above,
      canSendEmpty,
      onTyping,
      tools,
      leading,
      people,
      onPasteFiles,
      onEditLast,
      onEscape,
      initialText,
      onTextChange,
      format,
      emoji,
    },
    ref,
  ) => {
    useEffect(() => emoji?.preload?.(), [emoji]);
    const placeMenu = useMenuPosition("suggestions");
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
      const fit = () => {
        el.style.height = "0px";
        el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
      };
      fit();
      // A new width wraps it differently: the phone turned, or the chat
      // opened before the app had any width (behind the lock screen).
      let width = el.clientWidth;
      const watch = new ResizeObserver(() => {
        if (el.clientWidth === width) return;
        width = el.clientWidth;
        fit();
      });
      watch.observe(el);
      return () => watch.disconnect();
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
    const people6 =
      mq && dismissed !== mq.start
        ? people!
            .filter((p) => p.name.toLowerCase().includes(q))
            .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)))
            .slice(0, 6)
        : [];
    // :emoji suggestions, when nobody's being mentioned.
    const eq = !people6.length && emoji ? emojiQuery(text, cursor) : null;
    const emoji8 = eq && dismissed !== eq.start ? emoji!.find(eq.query).slice(0, 8) : [];
    const matches: ({ kind: "person"; p: Mentionable } | { kind: "emoji"; e: EmojiSuggestion })[] = people6.length
      ? people6.map((p) => ({ kind: "person" as const, p }))
      : emoji8.map((e) => ({ kind: "emoji" as const, e }));
    const choose = (m: (typeof matches)[number]) => {
      if (m.kind === "person") {
        if (!mq) return;
        replaceRange(mq.start, cursor, `@${m.p.name} `);
      } else {
        if (!eq) return;
        replaceRange(eq.start, cursor, m.e.emoji);
        emoji?.picked?.(m.e.emoji);
      }
      setPick(0);
    };
    const suggesting = mq ?? eq;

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
          setDismissed(suggesting!.start);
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

    // The selection bar: over the start of the selected text, measured on the formatted copy.
    const [selection, setSelection] = useState<[number, number] | null>(null);
    const mirror = useRef<HTMLDivElement>(null);
    const outer = useRef<HTMLDivElement>(null);
    const [barAt, setBarAt] = useState<{ left: number; top: number } | null>(null);
    useLayoutEffect(() => {
      const box = mirror.current;
      const wrapper = outer.current;
      if (!format || !selection || selection[0] === selection[1] || !box || !wrapper) return setBarAt(null);
      const range = rangeAt(box, selection[0]);
      const r = range?.getClientRects()[0] ?? range?.getBoundingClientRect();
      if (!r) return setBarAt(null);
      const w = wrapper.getBoundingClientRect();
      setBarAt({ left: Math.max(8, Math.min(r.left - w.left, w.width - 200)), top: Math.max(r.top - w.top, 0) });
    }, [selection, text, format]);

    return (
      <div ref={outer} className="relative px-2 pt-1 pb-2">
        <AnimatePresence>
          {barAt && !matches.length && (
            <motion.div
              {...popUp}
              role="toolbar"
              aria-label="Format"
              style={{ left: barAt.left, top: barAt.top, transformOrigin: "bottom left" }}
              className="absolute z-30 -mt-11 flex gap-0.5 rounded-xl border border-line bg-surface p-0.5 shadow-pane"
            >
              {FORMATS.map((f) => (
                <button
                  key={f.mark}
                  type="button"
                  aria-label={f.label}
                  data-tooltip={"keys" in f ? `${f.label} (${f.keys})` : f.label}
                  // Keeps the box focused and its selection.
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => wrap(f.mark)}
                  className="flex size-8 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg"
                >
                  <f.Icon className="size-4" />
                </button>
              ))}
            </motion.div>
          )}
        </AnimatePresence>
        <AnimatePresence>
        {matches.length > 0 && (
          <motion.div
            {...popUp}
            ref={placeMenu}
            role="listbox"
            aria-label={matches[0]!.kind === "person" ? "People to mention" : "Emoji"}
            className="absolute right-2 bottom-full left-2 z-30 mb-1 rounded-xl border border-line bg-surface p-1 shadow-pane"
          >
            <div className="px-2 pt-1 pb-1.5 text-[11.5px] text-faint">
              {matches[0]!.kind === "person" ? "Mention" : `Emoji matching :${eq?.query ?? ""}`}
            </div>
            {matches.map((m, i) => (
              <button
                key={m.kind === "person" ? m.p.id : m.e.emoji}
                type="button"
                role="option"
                aria-selected={i === pick}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => choose(m)}
                onMouseEnter={() => setPick(i)}
                className={cn("flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left", i === pick && "bg-hover")}
              >
                {m.kind === "person" ? (
                  <>
                    <Avatar name={m.p.name} color={m.p.color} src={m.p.avatar} size="xs" />
                    <span className="text-[13.5px] text-fg">{m.p.name}</span>
                  </>
                ) : (
                  <>
                    {m.e.picture ? (
                      <img src={m.e.picture} alt="" className="size-6 object-contain" />
                    ) : (
                      <span className="emoji-glyph w-6 text-center text-[20px] leading-none">{m.e.emoji}</span>
                    )}
                    <span className="text-[13.5px] text-fg">:{m.e.name}:</span>
                  </>
                )}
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
            <div className="relative flex min-w-0 flex-1">
            {format && text && (
              <div
                ref={mirror}
                aria-hidden
                className={cn(BOX_TEXT, "pointer-events-none absolute inset-0 max-h-none overflow-hidden text-fg")}
              >
                {format(text).map((p, i) => (
                  <span key={i} className={cn(p.look.map((l) => LOOK_CLASS[l]))}>
                    {p.text}
                  </span>
                ))}
                {/* A last line that's empty still takes its height. */}
                {text.endsWith("\n") && " "}
              </div>
            )}
            <textarea
              ref={(el) => {
                inner.current = el;
                if (typeof ref === "function") ref(el);
                else if (ref) ref.current = el;
              }}
              rows={1}
              value={text}
              onChange={(e) => {
                const { value, selectionStart: end } = e.target;
                if (value[end - 1] === ":" && !(e.nativeEvent as InputEvent).isComposing) {
                  const code = /:([a-z0-9_+-]+):$/i.exec(value.slice(0, end));
                  const glyph = code && emoji?.resolve?.(code[1]!);
                  if (code && glyph) {
                    const next = value.slice(0, code.index) + glyph + value.slice(end);
                    const at = code.index + glyph.length;
                    setText(next);
                    setCursor(at);
                    noteTyping(next);
                    emoji?.picked?.(glyph);
                    requestAnimationFrame(() => {
                      if (inner.current?.value === next) inner.current.setSelectionRange(at, at);
                    });
                    return;
                  }
                }
                setText(e.target.value);
                setCursor(e.target.selectionStart);
                setPick(0);
                noteTyping(e.target.value);
              }}
              onSelect={(e) => {
                setCursor(e.currentTarget.selectionStart);
                setSelection([e.currentTarget.selectionStart, e.currentTarget.selectionEnd]);
              }}
              onScroll={(e) => {
                if (mirror.current) mirror.current.scrollTop = e.currentTarget.scrollTop;
              }}
              onKeyDown={onKeyDown}
              onBlur={() => {
                stopTyping();
                setSelection(null);
              }}
              onPaste={(e) => {
                const files = Array.from(e.clipboardData.files);
                if (files.length && onPasteFiles) {
                  e.preventDefault();
                  onPasteFiles(files);
                }
              }}
              placeholder={placeholder}
              disabled={disabled}
              className={cn(
                BOX_TEXT,
                "relative flex-1 resize-none bg-transparent text-fg outline-none placeholder:text-muted",
                // The formatted copy behind shows the text; the box keeps the caret and selection.
                format && text && "text-transparent caret-fg selection:bg-volt/30 selection:text-transparent",
              )}
            />
            </div>
            {tools?.(insert)}
            <button
              type="button"
              aria-label="Send"
              data-tooltip="Send (Enter)"
              onClick={send}
              disabled={(!text.trim() && !canSendEmpty) || disabled}
              className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-volt text-on-volt volt-button transition-[opacity,box-shadow] hover:bg-volt-hover active:not-disabled:translate-y-px disabled:opacity-30"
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

/** The message box's text metrics, shared by the box and the formatted copy behind it. */
const BOX_TEXT =
  "max-h-[240px] min-h-9 overflow-y-auto px-1 py-[7px] text-[15px] leading-[22px] break-words whitespace-pre-wrap [overflow-wrap:anywhere] [scrollbar-gutter:stable]";

/** A collapsed range at character `offset` of `root`'s text. */
function rangeAt(root: HTMLElement, offset: number): Range | null {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let left = offset;
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const len = n.textContent?.length ?? 0;
    if (left <= len) {
      // At the very end of a line, measure the next character instead (the start of the selection).
      const node = left === len && walk.nextNode() ? walk.currentNode : n;
      const at = node === n ? left : 0;
      const r = document.createRange();
      r.setStart(node, at);
      r.setEnd(node, Math.min(at + 1, node.textContent?.length ?? 0));
      return r;
    }
    left -= len;
  }
  return null;
}
