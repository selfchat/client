/**
 * Profile banners: a colour, a gradient, or a picture (selfchat-proto
 * `dm::Banner`), and how to draw one.
 */
import type { CSSProperties } from "react";

/** Largest banner picture the core accepts (selfchat-proto MAX_BANNER_BYTES). */
const MAX_BYTES = 192 * 1024;

/** Colours to pick from, readable behind white and dark text alike. */
export const BANNER_COLORS = ["#c8f542", "#42d6f5", "#f5a742", "#b07cf5", "#f54291", "#42f5b0", "#5b6cf5", "#3d413c"];

/** Gradients to pick from: [from, to, angle]. */
export const BANNER_GRADIENTS: [string, string, number][] = [
  ["#c8f542", "#42d6f5", 135],
  ["#f5a742", "#f54291", 135],
  ["#b07cf5", "#42d6f5", 120],
  ["#42f5b0", "#5b6cf5", 160],
  ["#f54291", "#b07cf5", 100],
  ["#1d2b1d", "#c8f542", 150],
];

export const colorBanner = (c: string) => `color:${c}`;
export const gradientBanner = ([a, b, angle]: [string, string, number]) => `gradient:${a},${b},${angle}`;

/**
 * The background for a banner; without one, a soft gradient of the
 * person's colour.
 */
export function bannerStyle(banner: string | null | undefined, color: string): CSSProperties {
  if (banner?.startsWith("color:")) return { background: banner.slice(6) };
  if (banner?.startsWith("gradient:")) {
    const [a, b, angle] = banner.slice(9).split(",");
    return { background: `linear-gradient(${angle}deg, ${a}, ${b})` };
  }
  if (banner?.startsWith("data:image/")) return { backgroundImage: `url("${banner}")`, backgroundSize: "cover", backgroundPosition: "center" };
  return {
    background: `linear-gradient(120deg, color-mix(in oklab, ${color} 70%, var(--color-surface)), color-mix(in oklab, ${color} 25%, var(--color-surface)))`,
  };
}

/**
 * Turns a picked image into a banner: cropped to 3:1 from the middle,
 * 960 pixels wide, WebP (or JPEG), small enough to send. Location and
 * other metadata don't survive the redraw.
 */
export async function makeBanner(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("Pick a picture file.");
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("That picture couldn't be opened.");
  });
  const ratio = 3;
  const srcW = Math.min(bitmap.width, bitmap.height * ratio);
  const srcH = srcW / ratio;
  for (const [width, quality] of [
    [960, 0.82],
    [960, 0.7],
    [720, 0.7],
    [540, 0.65],
  ] as const) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = Math.round(width / ratio);
    const g = canvas.getContext("2d");
    if (!g) break;
    g.imageSmoothingQuality = "high";
    g.drawImage(bitmap, (bitmap.width - srcW) / 2, (bitmap.height - srcH) / 2, srcW, srcH, 0, 0, canvas.width, canvas.height);
    let url = canvas.toDataURL("image/webp", quality);
    if (!url.startsWith("data:image/webp")) url = canvas.toDataURL("image/jpeg", quality);
    if (url.length <= MAX_BYTES) {
      bitmap.close();
      return url;
    }
  }
  bitmap.close();
  throw new Error("That picture is too detailed to use. Try another one.");
}
