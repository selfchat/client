import { useNarrow } from "../lib/narrow";

/** A phone-sized window uses compact navigation instead of a permanent column. */
export function useSideLayout(): boolean {
  return !useNarrow();
}
