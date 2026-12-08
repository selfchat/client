/**
 * Links for communities that people paste into the app.
 *
 * - **Owner link** (`selfchat://community-owner/…`): what a new community
 *   server shows. Whoever opens it first creates a community there and
 *   becomes its owner. Base64url JSON: `{ v: 1, server, relay?, token }`,
 *   as `selfchat-community owner-link` makes it (selfchat/community-server).
 * - **Invite link** (`selfchat://community/…`): joins a community. Its
 *   contents come with signing in on community servers; for now only its
 *   start is recognised.
 *
 * The app only reads these here to show what a link is; it doesn't use
 * the owner token yet.
 */

export const OWNER_LINK_PREFIX = "selfchat://community-owner/";
export const INVITE_LINK_PREFIX = "selfchat://community/";

export interface OwnerLink {
  /** The community server's key, base64url (its address). */
  server: string;
  /** A relay where it was reachable, if the link names one. */
  relay: string | null;
}

/** A server key: 32 bytes, base64url without padding. */
const SERVER_KEY = /^[A-Za-z0-9_-]{43}$/;

function decodeBase64Url(text: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  try {
    const bytes = Uint8Array.from(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** The owner link in `text`, or null if it isn't a valid one. */
export function parseOwnerLink(text: string): OwnerLink | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith(OWNER_LINK_PREFIX)) return null;
  const json = decodeBase64Url(trimmed.slice(OWNER_LINK_PREFIX.length));
  if (json === null) return null;
  let link: unknown;
  try {
    link = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof link !== "object" || link === null) return null;
  const { v, server, relay, token } = link as Record<string, unknown>;
  if (v !== 1 || typeof server !== "string" || !SERVER_KEY.test(server) || typeof token !== "string" || !token) return null;
  return { server, relay: typeof relay === "string" && relay ? relay : null };
}

export type CommunityLinkKind = "empty" | "owner" | "invite" | "other";

/** What someone pasted: an owner link, an invite link, or something else. */
export function communityLinkKind(text: string): CommunityLinkKind {
  const trimmed = text.trim();
  if (!trimmed) return "empty";
  if (trimmed.startsWith(OWNER_LINK_PREFIX)) return "owner";
  if (trimmed.startsWith(INVITE_LINK_PREFIX) && trimmed.length > INVITE_LINK_PREFIX.length) return "invite";
  return "other";
}

/** A server key short enough to read and compare: its start and end. */
export function shortServerKey(server: string): string {
  return server.length <= 14 ? server : `${server.slice(0, 6)}…${server.slice(-6)}`;
}

/** Invite links in some text, such as a message: whole links only, in order, each once. */
export function inviteLinksIn(text: string): string[] {
  const found = text.match(/selfchat:\/\/community\/[A-Za-z0-9_-]+/g) ?? [];
  return [...new Set(found)];
}

/** Whether some text is nothing but one invite link, so its card can stand in for it. */
export function inviteOnly(text: string): boolean {
  const links = inviteLinksIn(text);
  return links.length === 1 && text.trim() === links[0];
}
