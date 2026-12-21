/**
 * Shrinks a picture to fit `maxW` × `maxH` and `maxBytes` (as a data URL),
 * WebP where the browser can make it, JPEG otherwise. Redrawing also drops
 * location and other metadata. Null if it can't be made small enough.
 */
/**
 * A data URL as a Blob, decoded here: the desktop app's content policy
 * doesn't let `fetch` read data URLs.
 */
function toBlob(dataUrl: string): Blob {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl);
  if (!m) throw new Error("not a data URL");
  const raw = m[2] ? atob(m[3]) : decodeURIComponent(m[3]);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return new Blob([bytes], { type: m[1] ?? "application/octet-stream" });
}

export async function shrinkImage(
  source: Blob | string,
  { maxW, maxH, maxBytes }: { maxW: number; maxH: number; maxBytes: number },
): Promise<string | null> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(typeof source === "string" ? toBlob(source) : source);
  } catch {
    return null;
  }
  try {
    for (const [scale, quality] of [
      [1, 0.82],
      [1, 0.68],
      [0.75, 0.68],
      [0.5, 0.65],
      [0.35, 0.6],
    ] as const) {
      const fit = Math.min(1, maxW / bitmap.width, maxH / bitmap.height) * scale;
      const w = Math.max(1, Math.round(bitmap.width * fit));
      const h = Math.max(1, Math.round(bitmap.height * fit));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const g = canvas.getContext("2d");
      if (!g) return null;
      g.imageSmoothingQuality = "high";
      g.drawImage(bitmap, 0, 0, w, h);
      let url = canvas.toDataURL("image/webp", quality);
      if (!url.startsWith("data:image/webp")) url = canvas.toDataURL("image/jpeg", quality);
      if (url.length <= maxBytes) return url;
    }
    return null;
  } finally {
    bitmap.close();
  }
}

/** A picture's size, or nulls if it isn't one. */
export async function imageSize(blob: Blob): Promise<{ width: number | null; height: number | null }> {
  try {
    const b = await createImageBitmap(blob);
    const size = { width: b.width, height: b.height };
    b.close();
    return size;
  } catch {
    return { width: null, height: null };
  }
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

/** Puts a picture on the clipboard, as a PNG (the one kind every system takes). A GIF's first frame. */
export async function copyPicture(url: string): Promise<void> {
  const png = async () => {
    const img = new Image();
    // Asked for apart from the one on screen, so the canvas may be read.
    img.crossOrigin = "anonymous";
    img.src = url.startsWith("data:") || url.startsWith("blob:") ? url : `${url}?copy`;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext("2d")!.drawImage(img, 0, 0);
    return new Promise<Blob>((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error("no picture"))), "image/png"));
  };
  // The promise goes in straight away: some systems only allow copying during the click itself.
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png() })]);
}
