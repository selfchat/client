import { api, type Message, type OutgoingFile } from "../core/api";
import { shrinkImage } from "./images";

/** Largest preview picture the core accepts (selfchat-proto MAX_EMBED_IMAGE_BYTES). */
const MAX_IMAGE = 190 * 1024;
const LINK = /https?:\/\/[^\s<>]+[^\s<>.,;:!?'")\]]/u;

const VIDEO_MIME: Record<string, string> = { mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime", ogv: "video/ogg" };

/**
 * After sending a message with a link, makes its preview on this device
 * and attaches it, so friends see it without contacting the site. A link
 * to a video file (an .mp4 or the like) is downloaded here and sent as a
 * file with `sendFile`, so it plays in the chat. Quietly does nothing if
 * the page has nothing to show.
 */
export async function addLinkPreview(m: Message, sendFile?: (file: OutgoingFile) => void) {
  const url = LINK.exec(m.body)?.[0];
  if (!url) return;
  try {
    const p = await api.linkPreview(url);
    if (!p) return;
    if (p.isVideoFile) {
      const path = sendFile && (await api.downloadLinkVideo(url));
      if (path && sendFile) {
        const name = path.split(/[\/]/).pop()!.replace(/^[0-9a-f]{32}-/, "");
        const ext = name.split(".").pop()?.toLowerCase() ?? "";
        sendFile({ path, data: null, name, mime: VIDEO_MIME[ext] ?? "video/mp4", width: null, height: null });
      }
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
