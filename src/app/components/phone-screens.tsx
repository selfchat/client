/**
 * A phone's screens, laid out like the computer's: Direct messages and your
 * communities down the left, their chats or channels next to them, and what
 * you open slides over both. Swipe it to the right (or Back) to see them
 * again; swipe the list to the left to go back to what you had open.
 */
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { Outlet, useNavigate, useParams, useRouterState } from "@tanstack/react-router";
import { animate, useReducedMotion } from "motion/react";
import { screen } from "@selfchat/ui";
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
  const back = useRef<HTMLDivElement>(null);
  const shade = useRef<HTMLDivElement>(null);
  const front = useRef<HTMLDivElement>(null);
  const width = () => box.current?.clientWidth ?? window.innerWidth;
  /** What the three layers look like with what's open moved `x` to the right. */
  const at = (x: number) => ({
    front: `translateX(${x}px)`,
    back: `translateX(${(x - width()) * 0.2}px)`,
    shade: 0.35 * (1 - x / width()),
  });
  const running = useRef<{ stop: () => void }[]>([]);
  const stop = () => {
    running.current.forEach((r) => r.stop());
    running.current = [];
  };
  /** Puts what's open `x` to the right, as the finger moves it. Fully open, the list is hidden and nothing is moved. */
  const place = (x: number) => {
    stop();
    const look = at(x);
    if (front.current) front.current.style.transform = x > 0 ? look.front : "";
    if (shade.current) shade.current.style.opacity = String(look.shade);
    if (back.current) {
      back.current.style.transform = opened && x > 0 ? look.back : "";
      back.current.style.visibility = opened && x <= 0 ? "hidden" : "visible";
    }
  };
  /** Slides it there. Whole transforms, so the browser moves the layers itself and a chat still loading can't hold it up. */
  const slide = async (from: number, to: number, how: (typeof screen)["open"] | (typeof screen)["close"]) => {
    place(from);
    if (!front.current || !shade.current || !back.current) return;
    back.current.style.visibility = "visible";
    const [a, b] = [at(from), at(to)];
    const moves = [
      animate(front.current, { transform: [a.front, b.front] }, how),
      animate(back.current, { transform: [a.back, b.back] }, how),
      animate(shade.current, { opacity: [a.shade, b.shade] }, how),
    ];
    running.current = moves;
    await Promise.all(moves);
    // Stopped by a finger, or by another slide.
    if (running.current !== moves) return false;
    place(to);
    return true;
  };
  /** Where it is right now, also halfway through a slide. */
  const now = () => (front.current ? new DOMMatrix(getComputedStyle(front.current).transform).m41 : 0);

  // Opened from the list: it comes in from the right. Not when the app
  // starts, nor for a chat opened over another.
  const was = useRef(opened);
  useLayoutEffect(() => {
    const slides = opened && !was.current && !still;
    was.current = opened;
    if (slides) void slide(width(), 0, screen.open);
    else place(0);
    return stop;
  }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps

  const leave = () => {
    setFriendsOpen(false);
    if (direct || !communityId) void navigate({ to: "/direct" });
    else void navigate({ to: "/communities/$communityId", params: { communityId } });
  };
  const close = () => {
    if (still) return leave();
    void slide(now(), width(), screen.close).then((done) => done && leave());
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
      move: (d) => place(Math.min(d, width())),
      end: (finished) => (finished ? close() : void slide(now(), 0, screen.close)),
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
      <div ref={back} inert={opened} className="absolute inset-0 flex gap-2 px-2">
        <CommunityRail home />
        {list}
      </div>
      {opened && (
        <>
          <div ref={shade} aria-hidden className="pointer-events-none absolute inset-0 bg-black" />
          <div ref={front} className="absolute inset-0 flex bg-ground px-2">
            <Outlet />
          </div>
        </>
      )}
    </div>
  );
}
