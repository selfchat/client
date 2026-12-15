/**
 * Text size for this device: the whole app scales, so larger text never
 * crowds or clips. Kept on this device only (a phone and a big monitor want
 * different sizes).
 */
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { isTauri } from "@tauri-apps/api/core";
import { isMobileDevice } from "./platform";

const KEY = "selfchat.textSize";

export const TEXT_SIZES = [
  { value: 90, label: "Smaller" },
  { value: 100, label: "Default" },
  { value: 115, label: "Larger" },
  { value: 130, label: "Largest" },
] as const;

export function textSize(): number {
  try {
    const n = Number(localStorage.getItem(KEY));
    return TEXT_SIZES.some((s) => s.value === n) ? n : 100;
  } catch {
    return 100;
  }
}

/** The page scales itself: menus placed by the mouse land a little off, so only where the window can't do it. */
const scalePage = (size: number) => (document.documentElement.style.zoom = size === 100 ? "" : String(size / 100));

/** Applies a size, and remembers it when `save`. */
export function applyTextSize(size: number, save = false) {
  // On a computer the window scales the page, so every position, menu and
  // narrow-window layout follows the size too. Phones can't.
  if (isTauri() && !isMobileDevice) void getCurrentWebview().setZoom(size / 100).then(() => scalePage(100), () => scalePage(size));
  else scalePage(size);
  if (save) {
    try {
      localStorage.setItem(KEY, String(size));
    } catch {
      // Not remembered; it still applies now.
    }
  }
}
