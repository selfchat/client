/** The rules of swiping a phone's screens, on their own so they can be tested. */

/** How far a finger moves before it's a swipe rather than a tap. */
const SLOP_PX = 10;
/** Faster than this (px per ms), a short flick is enough. */
const FLICK = 0.45;
/** A flick still has to go this far. */
const FLICK_PX = 24;

/** Which way a finger is going, or null while it's too early to say. */
export function swipeDirection(dx: number, dy: number): "left" | "right" | "vertical" | null {
  if (Math.hypot(dx, dy) < SLOP_PX) return null;
  // Clearly sideways: a slanted scroll stays a scroll.
  if (Math.abs(dx) < Math.abs(dy) * 1.5) return "vertical";
  return dx > 0 ? "right" : "left";
}

/** Whether letting go finishes the swipe: far enough, or a quick flick the same way. `speed` is in px per ms. */
export function swipeFinishes(distance: number, speed: number, width: number): boolean {
  if (speed <= -FLICK) return false;
  return distance > width * 0.4 || (speed >= FLICK && distance > FLICK_PX);
}
