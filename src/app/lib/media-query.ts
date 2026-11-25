import { useSyncExternalStore } from "react";

/** Whether a media query matches, kept up to date as the window is resized. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mq = matchMedia(query);
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    },
    () => matchMedia(query).matches,
    () => false,
  );
}

/** Below this the members panel hides (it opens over the channel instead). */
export const WIDE_FOR_MEMBERS = "(min-width: 1020px)";
/** Below this the channels column becomes a slide-over. */
export const WIDE_FOR_CHANNELS = "(min-width: 720px)";
