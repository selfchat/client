/** Largest picture the core accepts, as a data URL (selfchat-proto MAX_AVATAR_BYTES). */
const MAX_BYTES = 96 * 1024;

/**
 * Turns a picked image file into a small square profile picture: cropped
 * to the middle, 256 pixels, WebP (or JPEG where WebP can't be made).
 * Location and other metadata don't survive the redraw.
 */
export async function makeAvatar(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("Pick a picture file.");
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("That picture couldn't be opened.");
  });
  const side = Math.min(bitmap.width, bitmap.height);
  for (const [size, quality] of [
    [256, 0.86],
    [256, 0.72],
    [192, 0.7],
    [128, 0.7],
  ] as const) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const g = canvas.getContext("2d");
    if (!g) break;
    g.imageSmoothingQuality = "high";
    g.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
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
