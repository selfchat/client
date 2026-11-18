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

/** Springs: `snappy` for presses and small things, `smooth` for panels and layout. */
export const spring = {
  snappy: { type: "spring", stiffness: 600, damping: 36, mass: 0.6 } satisfies Transition,
  smooth: { type: "spring", stiffness: 380, damping: 36 } satisfies Transition,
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

/** Something new arriving in a list (a message, a reaction). */
export const arrive = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0, transition: spring.smooth },
};

/** Content that opens and closes in place (bars above the composer). */
export const collapse = {
  initial: { height: 0, opacity: 0 },
  animate: { height: "auto", opacity: 1, transition: ease },
  exit: { height: 0, opacity: 0, transition: leave },
};
