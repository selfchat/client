/**
 * Message links: `selfchat://message/<chat>/<message>?at=<ms>`, or
 * `selfchat://message/<community>/<channel>/<message>?at=<ms>` for a
 * channel's, with `&file=<id>` for one of its files. Only someone who can
 * already read that chat or channel can follow one: it holds ids and the
 * time it was sent, never a name, a word or a key. No imports, so
 * `pnpm test:ui` can check it.
 */

export interface MessageLink {
  /** The community the channel is in; null for a direct chat or a group. */
  communityId: string | null;
  /** The chat or channel. */
  chatId: string;
  messageId: string;
  /** When it was sent (ms), to load a long chat back to it. */
  sentAt: number;
  /** One of the message's files. */
  fileId: string | null;
}

const ID = "[A-Za-z0-9_-]{1,64}";
/** A message link anywhere in some text. */
export const MESSAGE_LINK = `selfchat://message/${ID}(?:/${ID}){1,2}\\?at=\\d{1,15}(?:&file=${ID})?`;
const WHOLE = new RegExp(`^${MESSAGE_LINK}$`);
const ANY = new RegExp(MESSAGE_LINK, "g");

export function messageLink(l: MessageLink): string {
  const path = [l.communityId, l.chatId, l.messageId].filter((p) => p !== null).join("/");
  return `selfchat://message/${path}?at=${Math.round(l.sentAt)}${l.fileId ? `&file=${l.fileId}` : ""}`;
}

/** The message a link goes to, or null if it isn't a whole message link. */
export function parseMessageLink(text: string): MessageLink | null {
  const link = text.trim();
  if (!WHOLE.test(link)) return null;
  const [path, query] = link.slice("selfchat://message/".length).split("?") as [string, string];
  const ids = path.split("/");
  const asked = new URLSearchParams(query);
  return {
    communityId: ids.length === 3 ? ids[0]! : null,
    chatId: ids.at(-2)!,
    messageId: ids.at(-1)!,
    sentAt: Number(asked.get("at")),
    fileId: asked.get("file"),
  };
}

/** Text with its message links in words, for previews and notifications. */
export function wordMessageLinks(text: string): string {
  return text.replace(ANY, "(message link)");
}
