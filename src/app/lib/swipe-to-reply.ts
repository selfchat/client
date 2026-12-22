/**
 * Swiping a message to the left on a touch screen replies to it (to the
 * right goes back to the list). Listens only while a finger is down:
 * something on every message would be set up for each one when a chat opens.
 */
import type { PointerEvent as ReactPointerEvent } from "react";
import { animate } from "motion/react";
import { spring } from "@selfchat/ui";
import { swipeDirection } from "./swipe";

/** How far a message is swiped before letting go replies to it. */
const REPLY_PX = 56;
/** How much of the finger's way the message follows. */
const FOLLOW = 0.4;

/** Follows the finger that just went down on a message. */
export function followSwipeToReply(e: ReactPointerEvent<HTMLElement>, reply: () => void) {
  if (e.pointerType !== "touch" || !e.isPrimary) return;
  const row = e.currentTarget;
  const { pointerId: id, clientX: x, clientY: y } = e;
  let swiping = false;
  const stop = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
    window.removeEventListener("pointerdown", cancel);
  };
  const settle = () => {
    stop();
    if (!swiping) return;
    const from = row.style.transform || "translateX(0px)";
    void animate(row, { transform: [from, "translateX(0px)"] }, spring.snappy).then(() => (row.style.transform = ""));
  };
  const move = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    const dx = e.clientX - x;
    if (!swiping) {
      const way = swipeDirection(dx, e.clientY - y);
      if (!way) return;
      if (way !== "left" || window.getSelection()?.toString()) return stop();
      swiping = true;
    }
    row.style.transform = `translateX(${Math.min(0, dx) * FOLLOW}px)`;
  };
  const up = (e: PointerEvent) => {
    if (e.pointerId !== id) return;
    settle();
    if (swiping && e.clientX - x < -REPLY_PX) reply();
  };
  // Taken over by the system, or a second finger: a pinch, not a swipe.
  const cancel = () => settle();
  window.addEventListener("pointermove", move, { passive: true });
  window.addEventListener("pointerup", up, { passive: true });
  window.addEventListener("pointercancel", cancel, { passive: true });
  // The one that started this has passed by the time this is added.
  setTimeout(() => window.addEventListener("pointerdown", cancel, { passive: true }));
}
