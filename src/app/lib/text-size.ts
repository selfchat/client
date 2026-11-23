/**
 * Text size for this device: the whole app scales, so larger text never
 * crowds or clips. Kept on this device only (a phone and a big monitor want
 * different sizes).
 */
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

/** Applies a size, and remembers it when `save`. */
export function applyTextSize(size: number, save = false) {
  document.documentElement.style.zoom = size === 100 ? "" : String(size / 100);
  if (save) {
    try {
      localStorage.setItem(KEY, String(size));
    } catch {
      // Not remembered; it still applies now.
    }
  }
}
