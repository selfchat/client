import { api, type Message, type OutgoingFile } from "../core/api";
import { shrinkImage } from "./images";
import { LINK, MEDIA_MIME } from "./link-only";

export { linkOnly, mediaLink } from "./link-only";

/** Largest preview picture the core accepts (selfchat-proto MAX_EMBED_IMAGE_BYTES). */
const MAX_IMAGE = 190 * 1024;

/** Downloads a link to a GIF or a video into a file to send, or null when it's neither. */
export async function downloadLinkFile(url: string): Promise<OutgoingFile | null> {
  const path = await api.downloadLinkVideo(url);
  if (!path) return null;
  const name = path.split(/[\\/]/).pop()!.replace(/^[0-9a-f]{32}-/, "");
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return { path, data: null, name, mime: MEDIA_MIME[ext] ?? "video/mp4", width: null, height: null };
}

/**
 * After sending a message with a link, makes its preview on this device
 * and attaches it, so friends see it without contacting the site. A link
 * to a video file (an .mp4 or the like) or a GIF is downloaded here and
 * sent as a file with `sendFile`, so it plays in the chat. Quietly does
 * nothing if the page has nothing to show.
 */
export async function addLinkPreview(m: Message, sendFile?: (file: OutgoingFile) => void) {
  const url = LINK.exec(m.body)?.[0];
  if (!url) return;
  try {
    const p = await api.linkPreview(url);
    if (!p) return;
    if (p.isVideoFile || p.isGif) {
      const file = sendFile && (await downloadLinkFile(url));
      if (file && sendFile) sendFile(file);
      return;
    }
    // A picture that can't be shrunk is left out; the title still shows.
    const image = p.image
      ? await shrinkImage(p.image, p.isImage ? { maxW: 800, maxH: 600, maxBytes: MAX_IMAGE } : { maxW: 640, maxH: 360, maxBytes: MAX_IMAGE }).catch(
          () => null,
        )
      : null;
    if (p.isImage && !image) return;
    await api.setEmbed(m.id, { ...p, image });
  } catch {
    // No preview; the message itself is sent.
  }
}
