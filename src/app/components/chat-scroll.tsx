/**
 * How a list of messages scrolls, the same in a chat and a community
 * channel: it opens at the "New messages" divider (or the bottom), follows
 * new messages while you're at the bottom, loads older ones near the top,
 * and offers a way back down once you've scrolled up a screen or new ones
 * arrive. Also search (Ctrl+F, Edit › Find), going to a message picked in
 * search, and Jump to latest (Ctrl+J, End, View › Jump to latest).
 */
import { startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowDown } from "@selfchat/ui/icons";
import { popUp, toast } from "@selfchat/ui";
import type { Message } from "../core/api";
import { useUi } from "../core/ui-store";
import { useNarrow } from "../lib/narrow";
import { isMacDesktop } from "../lib/platform";
import { openLinkedPicture } from "./message-files";
import { jumpTo } from "./message-list";

/**
 * On a phone, how many messages a chat opens with: drawing them all first
 * would hold up its slide. The rest follow, above them, once it's there.
 */
const FIRST = 40;
const REST_AFTER_MS = 350;

export interface ChatScrollOptions {
  /** The chat or channel: opening another starts again. */
  id: string;
  list: Message[] | undefined;
  /** Messages from others after this are new: a chat opens at the first. */
  unreadAfter: number | null;
  hasOlder: () => boolean;
  /** Loads another page of older messages, or back to `since` (ms) when given. */
  loadOlder: (since?: number) => Promise<void>;
  /** The message box, for End while it's empty. */
  composer: RefObject<HTMLTextAreaElement | null>;
}

export function useChatScroll({ id, list: all, unreadAfter, hasOlder, loadOlder, composer }: ChatScrollOptions) {
  const narrow = useNarrow();
  /** The chat whose messages are all drawn. */
  const [whole, setWhole] = useState<string | null>(null);
  const some = narrow && whole !== id && !!all && all.length > FIRST;
  const list = useMemo(() => {
    if (!some) return all;
    const unread = unreadAfter === null ? -1 : all.findIndex((m) => !m.mine && m.sentAt > unreadAfter);
    // A few above the "New messages" divider too, to see where you were.
    return all.slice(Math.max(0, Math.min(all.length - FIRST, unread < 0 ? all.length : unread - 10)));
  }, [all, some, unreadAfter]);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // Going to an older message (a reply, a pin, search) offers the way back
  // to the newest, even when it's less than a screen up.
  const jumpedBack = useRef(false);
  // Until when a jump is scrolling: it starts at the bottom of a chat that's
  // just opened, which would otherwise pull it straight back down.
  const jumping = useRef(0);
  const jump = (messageId: string) => {
    jumpedBack.current = true;
    jumping.current = performance.now() + 1000;
    jumpTo(messageId);
  };

  const atBottom = useRef(true);
  const opened = useRef<string | null>(null);
  const lastSeen = useRef<string | undefined>(undefined);
  // While older messages load: a row that's already here, and where it is,
  // to put it back there once they're above it.
  const keep = useRef<{ oldest: string | undefined; row: Element; top: number } | null>(null);
  const keepPlace = (oldest: string | undefined) => {
    const rows = content.current?.querySelectorAll("[data-row]");
    // Not the first: its day divider goes when older messages of that day show.
    const row = rows?.[1] ?? rows?.[0];
    keep.current = row ? { oldest, row, top: row.getBoundingClientRect().top } : null;
  };
  useEffect(() => {
    if (!some) return;
    const rest = setTimeout(() => {
      keepPlace(shown.current?.[0]?.id);
      // In the background: a tap or a scroll meanwhile comes first.
      startTransition(() => setWhole(id));
    }, REST_AFTER_MS);
    return () => clearTimeout(rest);
  }, [some, id]);
  const shown = useRef(list);
  shown.current = list;
  const loadingOlder = useRef(false);
  const [newBelow, setNewBelow] = useState(0);
  const [readingBack, setReadingBack] = useState(false);
  const lastId = list?.at(-1)?.id;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !list) return;
    if (opened.current !== id) {
      opened.current = id;
      keep.current = null;
      const divider = el.querySelector<HTMLElement>("[data-unread-divider]");
      el.scrollTop = divider ? divider.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 12 : el.scrollHeight;
      atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      jumpedBack.current = false;
      setNewBelow(0);
      setReadingBack(false);
    } else if (keep.current && keep.current.oldest !== list[0]?.id) {
      const { row, top } = keep.current;
      if (row.isConnected) el.scrollTop += row.getBoundingClientRect().top - top;
      // Scrolled on to the next page before this one showed.
      if (loadingOlder.current) keepPlace(list[0]?.id);
      else keep.current = null;
    } else if (lastId !== lastSeen.current) {
      if (atBottom.current || list.at(-1)?.mine) {
        el.scrollTop = el.scrollHeight;
        setNewBelow(0);
      } else {
        setNewBelow((n) => n + 1);
      }
    }
    lastSeen.current = lastId;
  }, [list, lastId, id]);

  // Pictures, GIFs, videos and link previews load after the chat opens and
  // make it taller. While you're at the bottom, stay there as they do, and
  // when the chat itself gets shorter (the message box grows): otherwise
  // the newest messages end up below the window.
  useEffect(() => {
    const el = scroller.current;
    const inner = content.current;
    if (!el || !inner) return;
    const stay = new ResizeObserver(() => {
      if (atBottom.current && !loadingOlder.current && performance.now() > jumping.current) el.scrollTop = el.scrollHeight;
    });
    stay.observe(inner);
    stay.observe(el);
    return () => stay.disconnect();
  }, [id]);

  // Rows off screen are drawn only when they come near (see ROW in
  // message-list), so one above you can change height as you scroll up.
  // Most browsers keep what you're reading still; where one doesn't, move
  // the scroll by the same amount.
  const rows = useRef<ResizeObserver | null>(null);
  useEffect(() => {
    const el = scroller.current;
    if (!el || CSS.supports("overflow-anchor", "auto")) return;
    const heights = new WeakMap<Element, number>();
    const ro = new ResizeObserver((entries) => {
      const top = el.getBoundingClientRect().top;
      let shift = 0;
      for (const e of entries) {
        const h = e.borderBoxSize[0]?.blockSize ?? e.contentRect.height;
        const was = heights.get(e.target);
        heights.set(e.target, h);
        // Never drawn: its group had a guess for it, and that's what changed.
        if (!was || e.target.getBoundingClientRect().bottom > top + 1) continue;
        // A whole group above you changes by what its rows do.
        const group = e.target.parentElement?.closest("[data-row-group]");
        if (group && group.getBoundingClientRect().bottom <= top + 1) continue;
        shift += h - was;
      }
      if (shift && !atBottom.current) el.scrollTop += shift;
    });
    rows.current = ro;
    return () => {
      ro.disconnect();
      rows.current = null;
    };
  }, [id]);
  useEffect(() => {
    const ro = rows.current;
    if (ro) content.current?.querySelectorAll("[data-row], [data-row-group]").forEach((r) => ro.observe(r));
  }, [list]);

  // Groups of rows open two screens before you reach them: opened together
  // with their first rows, the browser loses what you're reading.
  const groups = useRef<IntersectionObserver | null>(null);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => entries.forEach((e) => e.target.toggleAttribute("data-near", e.isIntersecting)), {
      root: el,
      rootMargin: "200% 0px",
    });
    groups.current = io;
    return () => {
      io.disconnect();
      groups.current = null;
    };
  }, [id]);
  useEffect(() => {
    const io = groups.current;
    if (io) content.current?.querySelectorAll("[data-row-group]").forEach((g) => io.observe(g));
  }, [list, id]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const below = el.scrollHeight - el.scrollTop - el.clientHeight;
    atBottom.current = below < 80;
    if (atBottom.current) {
      jumpedBack.current = false;
      setNewBelow(0);
    }
    setReadingBack(!atBottom.current && (below > el.clientHeight || jumpedBack.current));
    if (keep.current) keep.current.top = keep.current.row.getBoundingClientRect().top;
    if (el.scrollTop < 400 && !some && hasOlder() && !loadingOlder.current) {
      loadingOlder.current = true;
      keepPlace(list?.[0]?.id);
      void loadOlder().finally(() => (loadingOlder.current = false));
    }
  };

  // Showing a message from search or a message link: load back to it if needed, then go there.
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    setSearching(false);
  }, [id]);
  const goTo = useRef<{ id: string; fileId?: string | null } | null>(null);
  const show = (target: { id: string; fileId?: string | null }) => {
    jump(target.id);
    // Once it has scrolled there, so the picture grows out of its place.
    if (target.fileId) setTimeout(() => openLinkedPicture(target.id, target.fileId!), 450);
  };
  const gone = (link?: boolean) => link && toast({ id: "message-link", text: "That message isn't here any more" });
  useEffect(() => {
    goTo.current = null;
  }, [id]);
  const jumpTarget = useUi((s) => s.jump);
  const clearJump = useUi((s) => s.jumpTo);
  useEffect(() => {
    if (!jumpTarget || jumpTarget.chatId !== id || !list) return;
    if (some) return setWhole(id);
    const target = jumpTarget;
    clearJump(null);
    void (async () => {
      const here = list.some((m) => m.id === target.id);
      if (!here && hasOlder()) {
        // Drawing a long way back takes a moment: go there once it's done.
        goTo.current = target;
        await loadOlder(target.sentAt);
        // Not there after all (deleted): don't go if it turns up much later.
        setTimeout(() => {
          if (goTo.current !== target) return;
          goTo.current = null;
          gone(target.link);
        }, 5000);
      } else if (!here) gone(target.link);
      else requestAnimationFrame(() => show(target));
    })();
  }, [jumpTarget, id, list, some]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const target = goTo.current;
    if (!target || !list?.some((m) => m.id === target.id)) return;
    goTo.current = null;
    show(target);
  }, [list]);
  // Find in chat: its keyboard shortcut, and Edit › Find in the Mac's menu bar.
  // Only asks made while this chat is open count, not one from before.
  const findAsked = useUi((s) => s.findAsked);
  const findSeen = useRef(findAsked);
  useEffect(() => {
    if (findAsked === findSeen.current) return;
    findSeen.current = findAsked;
    setSearching(true);
  }, [findAsked]);

  const toLatest = () => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    jumpedBack.current = false;
    setNewBelow(0);
    setReadingBack(false);
  };
  // Jump to latest: its keyboard shortcut, View › Jump to latest, and End
  // while the message box is empty (or nothing you can type in has the cursor).
  const latestAsked = useUi((s) => s.latestAsked);
  const latestSeen = useRef(latestAsked);
  useEffect(() => {
    if (latestAsked === latestSeen.current) return;
    latestSeen.current = latestAsked;
    toLatest();
  }, [latestAsked]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "End" || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      const at = document.activeElement as HTMLElement | null;
      const box = composer.current;
      const typing = at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement || !!at?.isContentEditable;
      if (typing && !(at === box && box?.value === "")) return;
      if (document.querySelector("[role='dialog'], [role='menu']")) return;
      e.preventDefault();
      useUi.getState().jumpToLatest();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return { list, scroller, content, onScroll, jump, newBelow, readingBack, toLatest, searching, setSearching };
}

/** "New messages · Jump to latest", just above the message box. */
export function JumpToLatest({ newBelow, readingBack, onClick }: { newBelow: number; readingBack: boolean; onClick: () => void }) {
  return (
    <div className="relative">
      <AnimatePresence>
        {(newBelow > 0 || readingBack) && (
          <motion.button
            key="latest"
            type="button"
            {...popUp}
            style={{ transformOrigin: "bottom center" }}
            onClick={onClick}
            title={`Jump to latest (${isMacDesktop ? "⌘J" : "Ctrl+J"})`}
            className="absolute -top-11 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-full max-w-[calc(100%-1.5rem)] border border-line bg-surface px-3 py-1.5 text-[12.5px] font-medium shadow-pane hover:border-line-strong"
          >
            <ArrowDown className="size-3.5 shrink-0" />
            <span className="truncate">
              {newBelow === 0 ? "You're viewing older messages" : newBelow === 1 ? "New message" : "New messages"} · Jump to latest
            </span>
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
}
