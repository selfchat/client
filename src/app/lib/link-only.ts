/**
 * Which links stand in for themselves: a message that's only a link shows
 * its preview alone, and a link to a GIF or a video file goes as the file.
 * No imports, so `pnpm test:ui` can check it.
 */
export const LINK = /https?:\/\/[^\s<>]+[^\s<>.,;:!?'")\]]/u;

export const MEDIA_MIME: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  ogv: "video/ogg",
  gif: "image/gif",
};

/** Whether `body` is nothing but the link its preview is for, so the preview can stand in for it. */
export function linkOnly(body: string, url: string): boolean {
  const trim = (u: string) => u.trim().replace(/\/+$/, "");
  return body.trim() !== "" && trim(body) === trim(url);
}

/**
 * The link, when a message is only a link to a GIF or a video file (by its
 * ending): those are sent as the file itself, so they play in the chat.
 */
export function mediaLink(text: string): string | null {
  const t = text.trim();
  const m = LINK.exec(t);
  if (!m || m[0] !== t) return null;
  try {
    const path = new URL(t).pathname.toLowerCase();
    return Object.keys(MEDIA_MIME).some((ext) => path.endsWith(`.${ext}`)) ? t : null;
  } catch {
    return null;
  }
}
