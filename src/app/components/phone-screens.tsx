/**
 * A phone's screens, laid out like the computer's: Direct messages and your
 * communities down the left, their chats or channels next to them, and what
 * you open slides over both. Swipe it to the right (or Back) to see them
 * again; swipe the list to the left to go back to what you had open.
 */
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { Outlet, useNavigate, useParams, useRouterState } from "@tanstack/react-router";
import { animate, motion, useMotionValue, useReducedMotion, useTransform } from "motion/react";
import { spring } from "@selfchat/ui";
import { firstTextChannel, useCommunities } from "../core/communities";
import { useUi } from "../core/ui-store";
import { setBackStep, somethingOnTop } from "../lib/back-button";
import { swipeDirection, swipeFinishes } from "../lib/swipe";
import { ChatList } from "../routes/_app/direct";
import { ChannelsPane } from "./community-channels";
import { CommunityRail } from "./community-rail";

/** Things that use a sideways finger themselves. */
const OWN_SWIPE = "input, textarea, [contenteditable=true], [role=slider], video, audio, [data-own-swipe]";

interface Swipe {
  /** While the finger moves, how far it went (never below 0). */
  move?: (distance: number) => void;
  /** Let go: whether it counts. */
  end: (finished: boolean) => void;
}

/** Listens for one-finger swipes on `box`. Only on the element itself, so dialogs over it never count. */
function useSwipes(box: React.RefObject<HTMLElement | null>, on: { left?: Swipe; right?: Swipe }) {
  const latest = useRef(on);
  latest.current = on;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let at: { id: number; x: number; y: number; swipe: Swipe | null; sign: 1 | -1; lastX: number; lastT: number; speed: number } | null = null;
    const down = (e: PointerEvent) => {
      // A second finger is a pinch, not a swipe.
      if (at || !e.isPrimary) {
        if (at?.swipe) at.swipe.end(false);
        at = null;
        return;
      }
      if (e.pointerType !== "touch" || somethingOnTop() || (e.target as Element).closest(OWN_SWIPE)) return;
      at = { id: e.pointerId, x: e.clientX, y: e.clientY, swipe: null, sign: 1, lastX: e.clientX, lastT: e.timeStamp, speed: 0 };
    };
    const move = (e: PointerEvent) => {
      if (!at || e.pointerId !== at.id) return;
      if (!at.swipe) {
        const way = swipeDirection(e.clientX - at.x, e.clientY - at.y);
        if (!way) return;
        const swipe = way === "vertical" ? undefined : latest.current[way];
        // Selecting text moves sideways too.
        if (!swipe || window.getSelection()?.toString()) {
          at = null;
          return;
        }
        at.swipe = swipe;
        at.sign = way === "right" ? 1 : -1;
      }
      const t = Math.max(1, e.timeStamp - at.lastT);
      at.speed = ((e.clientX - at.lastX) * at.sign) / t;
      at.lastX = e.clientX;
      at.lastT = e.timeStamp;
      at.swipe.move?.(Math.max(0, (e.clientX - at.x) * at.sign));
    };
    const up = (e: PointerEvent) => {
      if (!at || e.pointerId !== at.id) return;
      const { swipe, sign, x, speed, lastT } = at;
      at = null;
      // Held still before letting go: no flick.
      swipe?.end(swipeFinishes((e.clientX - x) * sign, e.timeStamp - lastT > 80 ? 0 : speed, el.clientWidth));
    };
    const cancel = (e: PointerEvent) => {
      if (!at || e.pointerId !== at.id) return;
      at.swipe?.end(false);
      at = null;
    };
    el.addEventListener("pointerdown", down, { passive: true });
    el.addEventListener("pointermove", move, { passive: true });
    el.addEventListener("pointerup", up, { passive: true });
    el.addEventListener("pointercancel", cancel, { passive: true });
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", cancel);
    };
  }, [box]);
}

export function PhoneScreens() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // Settings has its own list and its own way back.
  if (!pathname.startsWith("/direct") && !pathname.startsWith("/communities")) return <Outlet />;
  return <Places direct={pathname.startsWith("/direct")} />;
}

function Places({ direct }: { direct: boolean }) {
  const { chatId, communityId, channelId } = useParams({ strict: false });
  const friends = useUi((s) => s.friendsOpen);
  const community = useCommunities((s) => s.communities.find((c) => c.id === communityId));
  const opened = direct ? !!chatId || friends : !!community && !!channelId;
  // With nothing to list, the page says so next to the communities.
  const list = direct ? (
    <ChatList />
  ) : community && (channelId || firstTextChannel(community)) ? (
    <ChannelsPane community={community} activeChannel={channelId} className="w-auto min-w-0 flex-1" />
  ) : (
    <Outlet />
  );
  return <Slide opened={opened} direct={direct} chatId={chatId} communityId={communityId} list={list} />;
}

function Slide({ opened, direct, chatId, communityId, list }: { opened: boolean; direct: boolean; chatId?: string; communityId?: string; list: ReactNode }) {
  const navigate = useNavigate();
  const box = useRef<HTMLDivElement>(null);
  const still = useReducedMotion();
  const setFriendsOpen = useUi((s) => s.setFriendsOpen);
  /** How far what's open has moved to the right. */
  const x = useMotionValue(0);
  const width = () => box.current?.clientWidth ?? window.innerWidth;
  const listX = useTransform(x, (v) => (v - width()) * 0.2);
  const listShown = useTransform(x, (v) => (v > 0 ? "visible" : "hidden"));
  const shade = useTransform(x, (v) => 0.35 * (1 - v / width()));

  // Opened from the list: it comes in from the right. Not when the app
  // starts, nor for a chat opened over another.
  const was = useRef(opened);
  useLayoutEffect(() => {
    if (opened && !was.current && !still) {
      x.set(width());
      const run = animate(x, 0, spring.smooth);
      was.current = opened;
      return () => run.stop();
    }
    was.current = opened;
    x.set(0);
  }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps

  const leave = () => {
    setFriendsOpen(false);
    if (direct || !communityId) void navigate({ to: "/direct" });
    else void navigate({ to: "/communities/$communityId", params: { communityId } });
  };
  const close = () => {
    if (still) return leave();
    void animate(x, width(), spring.snappy).then(leave);
  };

  // Back: what's open, then a community, then the app itself.
  useEffect(
    () =>
      setBackStep(() => {
        if (opened) close();
        else if (!direct) void navigate({ to: "/direct" });
        else return "leave";
        return "done";
      }),
  );

  // The chat that was open last, to swipe back to.
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (chatId) last.current = chatId;
  }, [chatId]);
  const lastChannel = useCommunities((s) => (communityId ? s.lastChannel[communityId] : undefined));

  useSwipes(box, {
    right: opened ? {
      move: (d) => x.set(Math.min(d, width())),
      end: (finished) => (finished ? close() : void animate(x, 0, spring.snappy)),
    } : undefined,
    left: opened ? undefined : {
      end: (finished) => {
        if (!finished) return;
        if (!direct && communityId && lastChannel) void navigate({ to: "/communities/$communityId/$channelId", params: { communityId, channelId: lastChannel } });
        else if (direct && last.current) void navigate({ to: "/direct/$chatId", params: { chatId: last.current } });
      },
    },
  });

  return (
    <div ref={box} data-phone-screens className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
      <motion.div
        inert={opened}
        className="absolute inset-0 flex gap-2 px-2"
        style={opened ? { x: listX, visibility: listShown } : { x: 0, visibility: "visible" }}
      >
        <CommunityRail home />
        {list}
      </motion.div>
      {opened && (
        <>
          <motion.div aria-hidden className="pointer-events-none absolute inset-0 bg-black" style={{ opacity: shade }} />
          <motion.div className="absolute inset-0 flex bg-ground px-2" style={{ x }}>
            <Outlet />
          </motion.div>
        </>
      )}
    </div>
  );
}
