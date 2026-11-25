/**
 * Dragging channels and categories in a community's channel list.
 *
 * Motion's `Reorder` only works inside one list, and channels also move
 * between categories, so this follows the pointer itself: picking an item up
 * swaps it for a drop slot in the list (everything else makes room with layout
 * animations) and shows a copy that follows the pointer, lifted with a shadow.
 * Where the slot sits comes from where the pointer is over the lists. On drop
 * the copy settles into the slot with a spring; Escape puts it back. A mouse
 * picks an item up after a few pixels of movement; touch after a short press,
 * and letting go again without moving opens the item's menu.
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { animate, motion, useMotionValue, useReducedMotion, type MotionValue } from "motion/react";
import { dropSlot, lift, spring } from "@selfchat/ui";
import { moveCategory, moveChannel, placeOf, samePlace, type Place } from "../lib/channel-order";
import { useCommunities, type Community } from "../core/communities";

export type Drag =
  | { kind: "channel"; id: string; place: Place; slotHeight: number }
  | { kind: "category"; id: string; index: number; slotHeight: number };

type Point = { x: number; y: number };

interface Ghost {
  kind: Drag["kind"];
  id: string;
  left: number;
  top: number;
  width: number;
  held: boolean;
}

export interface ChannelDnd {
  /** What's being dragged and where it would land, or null. */
  drag: Drag | null;
  /** The community's layout with the dragged item at its would-be spot. */
  layout: Community;
  ghost: Ghost | null;
  x: MotionValue<number>;
  y: MotionValue<number>;
  opacity: MotionValue<number>;
  /**
   * Spread on the element you pick up (a channel's row, or a category's
   * heading). `onHold` runs when a finger picks it up and lets go in place.
   */
  source: (kind: Drag["kind"], id: string, onHold?: (at: Point) => void) => { onPointerDown?: (e: ReactPointerEvent<HTMLElement>) => void };
  /** Tell screen readers what just moved. */
  announce: (text: string) => void;
  announcement: string;
}

/** Pixels a mouse or finger moves before it counts as dragging. */
const MOUSE_SLOP = 4;
const TOUCH_SLOP = 8;
/** Milliseconds a finger rests on an item to pick it up. */
const LONG_PRESS = 380;
/** How close to the list's top or bottom starts it scrolling. */
const EDGE = 40;

/** How far down `el` sits in the scrolled list, ignoring any animation still moving it. */
function topIn(el: HTMLElement, scroller: HTMLElement): number {
  let top = 0;
  for (let n: HTMLElement | null = el; n && n !== scroller; n = n.offsetParent as HTMLElement | null) top += n.offsetTop;
  return top;
}
const middle = (el: HTMLElement, scroller: HTMLElement) => topIn(el, scroller) + el.offsetHeight / 2;
const all = (root: HTMLElement, selector: string) => [...root.querySelectorAll<HTMLElement>(selector)];

/** The place a dragged channel would land with the pointer at `y` (in the list's own coordinates). */
function channelPlaceAt(scroller: HTMLElement, community: Community, id: string, y: number): Place {
  let category: string | null = null;
  all(scroller, "[data-dnd-category]").forEach((section, i) => {
    // The space above a heading is shared: its top half still belongs to the list above.
    if (y >= topIn(section, scroller) + (i === 0 ? 8 : 6)) category = section.dataset.dndCategory ?? null;
  });
  const k = community.categories.find((c) => c.id === category);
  // Over a folded category it goes to the end.
  if (k?.folded) return { category, index: k.channels.filter((c) => c !== id).length };
  const list = all(scroller, "[data-dnd-list]").find((el) => el.dataset.dndList === (category ?? ""));
  const rows = list ? all(list, "[data-dnd-row]") : [];
  return { category, index: rows.filter((row) => middle(row, scroller) < y).length };
}

/** The position a dragged category would take with the pointer at `y`. */
function categoryIndexAt(scroller: HTMLElement, y: number): number {
  return all(scroller, "[data-dnd-category]").filter((section) => middle(section, scroller) < y).length;
}

export function useChannelDrag(community: Community, manage: boolean, scroller: RefObject<HTMLElement | null>): ChannelDnd {
  const [drag, setDragState] = useState<Drag | null>(null);
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const [announcement, announce] = useState("");
  const reduced = useReducedMotion();
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const opacity = useMotionValue(1);
  const live = useRef({
    community,
    drag: null as Drag | null,
    /** Stops listening for the press or drag in progress. */
    stop: null as (() => void) | null,
    /** Stops a copy that's still flying into place. */
    halt: null as (() => void) | null,
  });
  live.current.community = community;

  const setDrag = (d: Drag | null) => {
    live.current.drag = d;
    setDragState(d);
  };

  // Let go of the page if the list goes away mid-drag.
  useEffect(
    () => () => {
      live.current.stop?.();
      live.current.halt?.();
    },
    [],
  );

  const pick = (kind: Drag["kind"], id: string, el: HTMLElement, from: Point, at: Point, touch: boolean, onHold?: (at: Point) => void) => {
    const s = live.current;
    const c = s.community;
    const rect = el.getBoundingClientRect();
    const place = placeOf(c, id);
    const origin: Drag | null =
      kind === "category"
        ? { kind, id, index: c.categories.findIndex((k) => k.id === id), slotHeight: rect.height }
        : place
          ? { kind, id, place, slotHeight: rect.height }
          : null;
    if (!origin) return;
    let pointer = at;
    let moved = !touch;
    let frame = 0;
    const follow = () => {
      // The copy mostly stays in its column, with a little give sideways.
      x.set(Math.max(-14, Math.min(14, (pointer.x - from.x) * 0.25)));
      y.set(pointer.y - from.y);
    };
    follow();
    opacity.set(1);
    setDrag(origin);
    setGhost({ kind, id, left: rect.left, top: rect.top, width: rect.width, held: true });

    /** See what the pointer is over, and move the slot there. */
    const aim = () => {
      const list = scroller.current;
      const d = s.drag;
      // A held finger leaves things where they are until it moves.
      if (!list || !d || !moved) return;
      const over = pointer.y - list.getBoundingClientRect().top + list.scrollTop;
      if (d.kind === "channel") {
        const next = channelPlaceAt(list, s.community, d.id, over);
        if (!samePlace(next, d.place)) setDrag({ ...d, place: next });
      } else {
        const index = categoryIndexAt(list, over);
        if (index !== d.index) setDrag({ ...d, index });
      }
    };
    // Each frame: scroll when near an edge, then aim.
    const tick = () => {
      const list = scroller.current;
      if (list && moved) {
        const box = list.getBoundingClientRect();
        const above = box.top + EDGE - pointer.y;
        const below = pointer.y - (box.bottom - EDGE);
        if (above > 0) list.scrollTop -= Math.ceil((Math.min(EDGE, above) / EDGE) * 10);
        else if (below > 0) list.scrollTop += Math.ceil((Math.min(EDGE, below) / EDGE) * 10);
      }
      aim();
      frame = requestAnimationFrame(tick);
    };

    const onMove = (e: PointerEvent) => {
      pointer = { x: e.clientX, y: e.clientY };
      if (Math.hypot(pointer.x - from.x, pointer.y - from.y) > TOUCH_SLOP) moved = true;
      follow();
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Only the drag ends, not whatever else Escape would close.
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    };
    const onMenu = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("contextmenu", onMenu, true);
    window.addEventListener("blur", onCancel);
    const body = document.body;
    const before = { select: body.style.userSelect, cursor: body.style.cursor };
    body.style.userSelect = "none";
    body.style.cursor = "grabbing";
    frame = requestAnimationFrame(tick);

    const stop = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("contextmenu", onMenu, true);
      window.removeEventListener("blur", onCancel);
      body.style.userSelect = before.select;
      body.style.cursor = before.cursor;
      s.stop = null;
    };
    s.stop = stop;

    const finish = (commit: boolean) => {
      if (!s.stop) return;
      if (commit) aim();
      stop();
      // Letting go isn't a click on whatever is underneath.
      const swallow = (e: Event) => {
        e.preventDefault();
        e.stopPropagation();
      };
      const unswallow = () => window.removeEventListener("click", swallow, true);
      window.addEventListener("click", swallow, true);
      window.addEventListener("pointerdown", unswallow, { capture: true, once: true });
      if (commit) window.setTimeout(unswallow, 50);

      const final = commit && s.drag ? s.drag : origin;
      setDrag(final);
      setGhost((g) => (g ? { ...g, held: false } : g));

      const land = () => {
        s.halt = null;
        const now = s.community;
        if (final.kind === "channel" && origin.kind === "channel" && !samePlace(final.place, origin.place)) {
          useCommunities.getState().moveChannel(now.id, final.id, final.place);
          const k = now.categories.find((c) => c.id === final.place.category);
          announce(`Moved ${now.channels[final.id]?.name ?? "the channel"} to ${k ? k.name : "no category"}, position ${final.place.index + 1}.`);
        } else if (final.kind === "category" && origin.kind === "category" && final.index !== origin.index) {
          useCommunities.getState().moveCategory(now.id, final.id, final.index);
          announce(`Moved ${now.categories.find((k) => k.id === final.id)?.name ?? "the category"} to position ${final.index + 1}.`);
        }
        setDrag(null);
        setGhost(null);
        if (commit && !moved) onHold?.(from);
      };

      if (reduced) return land();
      // A folded category swallows what's dropped on it, so the copy fades as it goes in.
      const folded = final.kind === "channel" && !!s.community.categories.find((k) => k.id === final.place.category)?.folded;
      const fading = folded ? animate(opacity, 0, { duration: 0.2 }) : null;
      // Fly to the slot, which may still be settling itself, so look for it each frame.
      const start = { x: x.get(), y: y.get() };
      const flight = animate(0, 1, {
        ...spring.smooth,
        onUpdate: (p) => {
          const slot = scroller.current?.querySelector("[data-dnd-slot]")?.getBoundingClientRect();
          if (!slot) return;
          x.set(start.x + (slot.left - rect.left - start.x) * p);
          y.set(start.y + (slot.top - rect.top - start.y) * p);
        },
        onComplete: land,
      });
      s.halt = () => {
        flight.stop();
        fading?.stop();
      };
    };
  };

  const source: ChannelDnd["source"] = (kind, id, onHold) => {
    if (!manage) return {};
    return {
      onPointerDown: (e) => {
        const s = live.current;
        if (e.button !== 0 || !e.isPrimary || s.drag || s.stop) return;
        const target = e.target as HTMLElement;
        if (target.closest("[data-no-drag]")) return;
        const el = e.currentTarget;
        const touch = e.pointerType !== "mouse";
        const from = { x: e.clientX, y: e.clientY };
        let last = from;
        let timer = 0;
        let picked = false;
        // A finger that has picked something up mustn't scroll the list. Listen on what it
        // touched: touch events keep going there even once that has left the page.
        const holdStill = (ev: TouchEvent) => {
          if (picked && ev.cancelable) ev.preventDefault();
        };
        const unhold = () => target.removeEventListener("touchmove", holdStill);
        const release = () => {
          window.clearTimeout(timer);
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", end);
          window.removeEventListener("pointercancel", end);
          s.stop = null;
        };
        const end = () => {
          release();
          unhold();
        };
        const go = () => {
          release();
          picked = true;
          if (touch) {
            target.addEventListener("touchend", unhold, { once: true });
            target.addEventListener("touchcancel", unhold, { once: true });
          }
          pick(kind, id, el, from, last, touch, onHold);
        };
        const onMove = (ev: PointerEvent) => {
          last = { x: ev.clientX, y: ev.clientY };
          if (Math.hypot(last.x - from.x, last.y - from.y) <= (touch ? TOUCH_SLOP : MOUSE_SLOP)) return;
          // A finger that moves before it has picked anything up is scrolling.
          if (touch) end();
          else go();
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", end);
        window.addEventListener("pointercancel", end);
        if (touch) {
          target.addEventListener("touchmove", holdStill, { passive: false });
          timer = window.setTimeout(go, LONG_PRESS);
        }
        s.stop = end;
      },
    };
  };

  const layout = useMemo<Community>(() => {
    if (!drag) return community;
    return drag.kind === "channel" ? moveChannel(community, drag.id, drag.place) : moveCategory(community, drag.id, drag.index);
  }, [community, drag]);

  return { drag, layout, ghost, x, y, opacity, source, announce, announcement };
}

/** The copy of the dragged item that follows the pointer, lifted above the list. */
export function DragGhost({ dnd, children }: { dnd: ChannelDnd; children: ReactNode }) {
  const g = dnd.ghost;
  if (!g) return null;
  return createPortal(
    <motion.div
      aria-hidden
      inert
      data-dnd-ghost
      style={{ position: "fixed", left: g.left, top: g.top, width: g.width, x: dnd.x, y: dnd.y, opacity: dnd.opacity, zIndex: 60 }}
      className="pointer-events-none"
    >
      {/* The lift sits inside, so its scale doesn't fight the position following the pointer. */}
      <motion.div variants={lift.item} initial="rest" animate={g.held ? "held" : "rest"} className="relative">
        <motion.span variants={lift.shadow} className="absolute inset-0 rounded-[10px] border border-line-strong shadow-pop" />
        <div className="relative rounded-[10px] bg-surface">{children}</div>
      </motion.div>
    </motion.div>,
    document.body,
  );
}

/** Where the dragged item will land: a gap its size with a line in it. `offset` is the space above it. */
export function DropSlot({ height, offset = 0 }: { height: number; offset?: number }) {
  return (
    <motion.div layout="position" transition={spring.smooth} {...dropSlot} aria-hidden style={{ paddingTop: offset }}>
      <div data-dnd-slot style={{ height }} className="relative rounded-[10px] bg-volt-soft">
        <span className="absolute inset-x-2 top-1/2 h-0.5 -translate-y-1/2 rounded-full bg-volt-text" />
        <span className="absolute top-1/2 left-0.5 size-2 -translate-y-1/2 rounded-full border-2 border-volt-text bg-pane" />
      </div>
    </motion.div>
  );
}
