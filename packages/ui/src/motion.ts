/**
 * Shared animation presets for Motion (https://motion.dev, `motion/react`).
 * Use these instead of one-off values so the app moves the same way
 * everywhere. Reduced motion is honoured app-wide by `<MotionConfig
 * reducedMotion="user">` at the root. See AGENTS.md › Animation.
 *
 *   <AnimatePresence>{open && <motion.div {...pop}>…</motion.div>}</AnimatePresence>
 */
import type { Transition } from "motion/react";

/** Quick ease-out for things appearing; slightly quicker for leaving. */
export const ease: Transition = { duration: 0.16, ease: [0.2, 0, 0, 1] };
const leave: Transition = { duration: 0.11, ease: [0.4, 0, 1, 1] };
const panelLeave: Transition = { duration: 0.18, ease: [0.4, 0, 1, 1] };

/** Springs: `snappy` for presses and small things, `smooth` for panels and layout. */
export const spring = {
  snappy: { type: "spring", stiffness: 600, damping: 36, mass: 0.6 } satisfies Transition,
  smooth: { type: "spring", stiffness: 380, damping: 36 } satisfies Transition,
  /** A little overshoot, for something small landing (a reaction). */
  bouncy: { type: "spring", stiffness: 520, damping: 14, mass: 0.6 } satisfies Transition,
};

/**
 * A phone's screen sliding over the one before it, and back. Timed rather
 * than a spring: it ends when it looks finished, so what's under it can be
 * tapped at once.
 */
export const screen = {
  open: { duration: 0.26, ease: [0.22, 1, 0.36, 1] } satisfies Transition,
  close: { duration: 0.2, ease: [0.32, 0.72, 0, 1] } satisfies Transition,
};

/** Fades only: overlays, backdrops, hints. */
export const fade = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: ease },
  exit: { opacity: 0, transition: leave },
};

/** Menus and popovers opening above their button (grow up from below). */
export const popUp = {
  initial: { opacity: 0, y: 6, scale: 0.97 },
  animate: { opacity: 1, y: 0, scale: 1, transition: ease },
  exit: { opacity: 0, y: 4, scale: 0.98, transition: leave },
};

/** Menus and popovers opening below their button. */
export const popDown = {
  initial: { opacity: 0, y: -6, scale: 0.97 },
  animate: { opacity: 1, y: 0, scale: 1, transition: ease },
  exit: { opacity: 0, y: -4, scale: 0.98, transition: leave },
};

/** Dialogs and other centred panels. */
export const pop = {
  initial: { opacity: 0, scale: 0.96 },
  animate: { opacity: 1, scale: 1, transition: spring.smooth },
  exit: { opacity: 0, scale: 0.97, transition: leave },
};

/**
 * The next step of a flow replacing the last (setup steps, a dialog's
 * pages). Use inside `<AnimatePresence mode="wait">` with `key={step}`.
 */
export const slide = {
  initial: { opacity: 0, x: 12 },
  animate: { opacity: 1, x: 0, transition: spring.smooth },
  exit: { opacity: 0, x: -8, transition: leave },
};

/** A reaction landing on a message: pops in with a little bounce. */
export const reactionPop = {
  initial: { opacity: 0, scale: 0.4 },
  // The size bounces; the fade doesn't.
  animate: { opacity: 1, scale: 1, transition: { ...spring.bouncy, opacity: ease } },
  exit: { opacity: 0, scale: 0.6, transition: leave },
};

/** The ring around someone as they start talking: lands at once, and lets go slowly, so short pauses don't flicker. */
export const speaking = {
  initial: { opacity: 0, scale: 0.9 },
  animate: { opacity: 1, scale: 1, transition: { ...spring.bouncy, damping: 18, opacity: { duration: 0.08 } } },
  exit: { opacity: 0, scale: 0.97, transition: { duration: 0.25, ease: [0.4, 0, 1, 1] as [number, number, number, number] } },
};

/** Something new arriving in a list (a message, a reaction). */
export const arrive = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0, transition: spring.smooth },
};

/**
 * A side panel sliding in from the right edge (the chat's details). The
 * wrapper grows to `width` and takes back the 8px gap between panes; its
 * contents slide in a little behind it.
 */
export function sidePanel(width: number, gap = 8) {
  return {
    panel: {
      initial: { width: 0, marginLeft: -gap, opacity: 0 },
      animate: { width, marginLeft: 0, opacity: 1, transition: spring.smooth },
      exit: { width: 0, marginLeft: -gap, opacity: 0, transition: panelLeave },
    },
    content: {
      initial: { x: 24 },
      animate: { x: 0, transition: spring.smooth },
      exit: { x: 24, transition: leave },
    },
  };
}

/** Content that opens and closes in place (bars above the composer). */
export const collapse = {
  initial: { height: 0, opacity: 0 },
  animate: { height: "auto", opacity: 1, transition: ease },
  exit: { height: 0, opacity: 0, transition: leave },
};

/**
 * A panel sliding over the window from one edge (the channels of a community
 * or its members in a narrow window), with a `fade` backdrop behind it.
 */
export function drawer(from: "left" | "right") {
  const x = from === "left" ? -32 : 32;
  return {
    initial: { opacity: 0, x },
    animate: { opacity: 1, x: 0, transition: spring.smooth },
    exit: { opacity: 0, x, transition: leave },
  };
}

/**
 * Something picked up to be dragged (a channel, a category): it grows a
 * little, steps aside so you can see where it will land, and a shadow fades
 * in; all of it settles back when it's dropped. Use as `variants` with
 * `animate="held"` / `"rest"`.
 */
export const lift = {
  item: {
    rest: { scale: 1, x: 0, transition: spring.smooth },
    held: { scale: 1.03, x: 18, transition: spring.snappy },
  },
  shadow: {
    rest: { opacity: 0, transition: ease },
    held: { opacity: 1, transition: ease },
  },
};

/** The gap a dragged item will land in, fading in as it opens. */
export const dropSlot = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: ease },
};
