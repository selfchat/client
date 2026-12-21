/**
 * selfchat links opened from outside the app: a friend link, a community
 * invite or owner link, or a mailbox server's pairing link clicked in a
 * browser or another app. Each goes to the dialog or page you'd paste it
 * into, filled in, so you see what it is and choose to go ahead. A message
 * link goes straight to its message.
 */

export type OpenedLinkKind = "friend" | "invite" | "owner" | "pair" | "message";

const KINDS: [prefix: string, kind: OpenedLinkKind][] = [
  // Longest first: "community-owner" also starts with "community".
  ["selfchat://community-owner/", "owner"],
  ["selfchat://community/", "invite"],
  ["selfchat://add/", "friend"],
  ["selfchat://pair/", "pair"],
  ["selfchat://message/", "message"],
];

/** What a link opened from outside is, or null for one selfchat doesn't open this way. */
export function openedLinkKind(link: string): OpenedLinkKind | null {
  const text = link.trim();
  // Browsers sometimes add a slash at the end, or send selfchat:/ once.
  const fixed = text.replace(/^selfchat:\/(?!\/)/i, "selfchat://");
  for (const [prefix, kind] of KINDS) if (fixed.toLowerCase().startsWith(prefix) && fixed.length > prefix.length) return kind;
  return null;
}

/** The link as the app's fields expect it: `selfchat://`, no slash at the end. */
export function cleanOpenedLink(link: string): string {
  return link
    .trim()
    .replace(/^selfchat:\/(?!\/)/i, "selfchat://")
    .replace(/^selfchat:\/\//i, "selfchat://")
    .replace(/\/+$/, "");
}
