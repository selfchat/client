/** Largest picture the core accepts, as for a banner (selfchat-proto MAX_BANNER_BYTES). */
const MAX_BYTES = 192 * 1024;

/**
 * Turns a picked image into a wallpaper: its whole shape, shrunk until it's
 * small enough to keep and to send to your other devices. Location and
 * other metadata don't survive the redraw.
 */
export async function makeWallpaper(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("Pick a picture file.");
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("That picture couldn't be opened.");
  });
  try {
    for (const [side, quality] of [
      [1920, 0.8],
      [1920, 0.65],
      [1600, 0.6],
      [1280, 0.55],
      [960, 0.5],
      [640, 0.5],
    ] as const) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const g = canvas.getContext("2d");
      if (!g) break;
      g.imageSmoothingQuality = "high";
      g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      let url = canvas.toDataURL("image/webp", quality);
      if (!url.startsWith("data:image/webp")) url = canvas.toDataURL("image/jpeg", quality);
      if (url.length <= MAX_BYTES) return url;
    }
  } finally {
    bitmap.close();
  }
  throw new Error("That picture is too detailed to use. Try another one.");
}
