/**
 * Where the call's controls are on screen now, so there's one way to leave
 * it at a time: in the corner (call-dock.tsx), or in the call's own view
 * (call-stage.tsx) or the bar (call.tsx) where there's no corner.
 */
import { useLayoutEffect } from "react";
import { create } from "zustand";

type Place = "corner" | "view";

const usePlaces = create<Record<Place, number>>(() => ({ corner: 0, view: 0 }));

/** Says the call's controls are on screen at `place` while `on`. */
export function useCallPlace(place: Place, on: boolean) {
  useLayoutEffect(() => {
    if (!on) return;
    usePlaces.setState((s) => ({ ...s, [place]: s[place] + 1 }));
    return () => usePlaces.setState((s) => ({ ...s, [place]: s[place] - 1 }));
  }, [place, on]);
}

/** Whether the call's controls are on screen at `place`. */
export function useCallShownAt(place: Place): boolean {
  return usePlaces((s) => s[place] > 0);
}
