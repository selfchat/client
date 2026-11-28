import { useAppState } from "../core/queries";
import { isMobileDevice } from "../lib/platform";

/**
 * Direct messages and your communities in one column down the side
 * (Settings › Appearance › Layout), rather than tabs at the top. Computers
 * only: a phone shows one screen at a time either way.
 */
export function useSideLayout(): boolean {
  const layout = useAppState().data?.settings.layout;
  return !isMobileDevice && layout === "side";
}
