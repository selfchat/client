/**
 * A phone-sized window: one screen at a time instead of panes side by side.
 * Tablets and computers (768 px and wider) keep the panes.
 */
import { useSyncExternalStore } from "react";

const QUERY = "(max-width: 767px)";

const media = typeof window === "undefined" ? null : window.matchMedia(QUERY);

/** Whether the window is phone-sized, asked once. */
export const isNarrow = () => !!media?.matches;

/** Whether the window is phone-sized right now; follows rotating and resizing. */
export function useNarrow(): boolean {
  return useSyncExternalStore(
    (f) => {
      media?.addEventListener("change", f);
      return () => media?.removeEventListener("change", f);
    },
    () => !!media?.matches,
    () => false,
  );
}
