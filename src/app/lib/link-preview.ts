import { api, type Message } from "../core/api";
import { shrinkImage } from "./images";

/** Largest preview picture the core accepts (selfchat-proto MAX_EMBED_IMAGE_BYTES). */
const MAX_IMAGE = 190 * 1024;
const LINK = /https?:\/\/[^\s<>]+[^\s<>.,;:!?'")\]]/u;

/**
 * After sending a message with a link, makes its preview on this device
 * and attaches it, so friends see it without contacting the site. Quietly
 * does nothing if the page has nothing to show.
 */
export async function addLinkPreview(m: Message) {
  const url = LINK.exec(m.body)?.[0];
  if (!url) return;
  try {
    const p = await api.linkPreview(url);
    if (!p) return;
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
