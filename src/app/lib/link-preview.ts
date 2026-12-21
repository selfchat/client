import { api, type EmbedInfo, type Message, type OutgoingFile } from "../core/api";
import { shrinkImage } from "./images";
import { LINK, MEDIA_MIME, mediaLink } from "./link-only";
import { xPost } from "./x-post";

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

/** What someone wrote, ready to go. */
export interface Written {
  text: string;
  replyTo: string | null;
  mentions: string[];
  files: OutgoingFile[];
}

/**
 * How a place (a direct chat, a group or a channel) sends messages and
 * keeps previews, so links behave the same in all of them.
 */
export interface LinkPlace {
  /** Sends a message. Rejects when it couldn't be sent, which the place has shown. */
  send: (m: Written) => Promise<Message>;
  setPreview: (m: Message, embed: EmbedInfo) => Promise<void>;
  /**
   * Off where you may not send files (a channel you can only write in): a
   * link can't bring a picture or video in either, only its words.
   */
  media: boolean;
  /** The message waits for its server; `addLinkPreview` it once it's there. */
  onWaiting?: (m: Message) => void;
  /** A link's file is being fetched before it can go. */
  onPreparing?: (preparing: boolean) => void;
}

/**
 * Sends a message, with what its link shows. Only a link to a GIF or a
 * video goes as the file itself, so it plays in the chat; if that can't be
 * fetched, the link goes. Any other link gets its preview after it's sent.
 */
export async function sendWithLinks(m: Written, place: LinkPlace): Promise<void> {
  const link = place.media && m.files.length === 0 ? mediaLink(m.text) : null;
  try {
    if (link) {
      place.onPreparing?.(true);
      const file = await downloadLinkFile(link).catch(() => null);
      place.onPreparing?.(false);
      if (file) {
        await place.send({ text: "", replyTo: m.replyTo, mentions: [], files: [file] });
        return;
      }
    }
    const sent = await place.send(m);
    if (sent.id.startsWith("local-")) place.onWaiting?.(sent);
    else await addLinkPreview(sent, place);
  } catch {
    // Not sent: the place says so.
  }
}

/**
 * After sending a message with a link, makes its preview on this device
 * and attaches it, so nobody else has to contact the site. A link to a
 * video file (an .mp4 or the like) or a GIF is downloaded here and sent as
 * a file, so it plays in the chat. Quietly does nothing if the page has
 * nothing to show.
 */
export async function addLinkPreview(m: Message, place: LinkPlace) {
  const url = LINK.exec(m.body)?.[0];
  if (!url) return;
  try {
    const p = await api.linkPreview(url);
    if (!p) return;
    if (p.isVideoFile || p.isGif) {
      const file = place.media && (await downloadLinkFile(url));
      if (file) await place.send({ text: "", replyTo: null, mentions: [], files: [file] });
      return;
    }
    if (p.isImage && !place.media) return;
    // A post's picture shows whole, tall ones too; a page's is a banner.
    const size = p.isImage ? { maxW: 800, maxH: 600 } : xPost(url) ? { maxW: 800, maxH: 800 } : { maxW: 640, maxH: 360 };
    // A picture that can't be shrunk is left out; the title still shows.
    const image =
      p.image && place.media
        ? await shrinkImage(p.image, { ...size, maxBytes: MAX_IMAGE }).catch(() => null)
        : null;
    if (p.isImage && !image) return;
    const { title, description, site, isImage } = p;
    // Words alone, with none to show: no preview.
    if (!place.media && !title && !description) return;
    await place.setPreview(m, { url, title, description, site, isImage, image, video: place.media ? p.video : null });
  } catch {
    // No preview; the message itself is sent.
  }
}
