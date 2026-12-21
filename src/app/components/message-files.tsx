/**
 * What you can do with a file in a message, from its right-click menu:
 * copy or save it, link to it, or see it large. Files are encrypted and
 * live on people's own devices, so a file's link is one to its message
 * here in selfchat, not a web address.
 */
import { Copy, Download, Link2, Maximize2 } from "@selfchat/ui/icons";
import { api, errorMessage, type AttachmentInfo, type Message } from "../core/api";
import { linkTo } from "../core/message-links";
import { copyPicture } from "../lib/images";
import type { MenuItem } from "./people";

/** Marks where a file shows. A picture's is the button that opens it. */
export const fileMark = (a: AttachmentInfo) => ({ "data-file": a.id });

const wordFor = (a: AttachmentInfo) => (a.mime.startsWith("image/") ? "picture" : a.mime.startsWith("video/") ? "video" : "file");

/** Shows a file large, as clicking it does: a picture in the viewer, a video on the whole screen. */
function openFile(at: HTMLElement) {
  if (at instanceof HTMLVideoElement) void at.requestFullscreen?.().catch(() => {});
  else if (at instanceof HTMLButtonElement) at.click();
}

/** Opens a message's picture, for a link to it. Not one that's blurred until you click it, and never a video. */
export function openLinkedPicture(messageId: string, fileId: string) {
  const at = document.getElementById(`msg-${messageId}`)?.querySelector<HTMLElement>(`button[data-file="${CSS.escape(fileId)}"]`);
  if (at) openFile(at);
}

/** The menu for the file under the pointer; none when it isn't on a file. */
export function fileItems(m: Message, target: Element): MenuItem[] {
  const at = target.closest<HTMLElement>("[data-file]");
  const a = at && m.attachments.find((f) => f.id === at.dataset.file);
  if (!a) return [];
  const word = wordFor(a);
  const items: (MenuItem | false)[] = [
    a.ready &&
      word === "picture" &&
      typeof ClipboardItem !== "undefined" && {
        label: "Copy picture",
        icon: <Copy />,
        run: () => void copyPicture(api.attachmentUrl(m.id, a.id)).catch(() => alert("Couldn't copy the picture. Save it instead.")),
      },
    a.ready && {
      label: `Save ${word}`,
      icon: <Download />,
      run: () => void api.saveAttachmentAs(m.id, a.id, a.name).catch((e) => alert(errorMessage(e))),
    },
    { label: `Copy ${word} link`, icon: <Link2 />, run: () => void navigator.clipboard.writeText(linkTo(m, a.id)) },
    word !== "file" && { label: `Open ${word}`, icon: <Maximize2 />, run: () => openFile(at) },
  ];
  return items.filter((it): it is MenuItem => !!it).map((it, i) => (i ? it : { ...it, divider: true }));
}
