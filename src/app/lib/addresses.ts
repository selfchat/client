/**
 * IP addresses on screen, hidden as dots unless Settings › Privacy › Hide IP
 * addresses is off, so a screenshot or screen share doesn't give them away.
 * Names, such as a relay's, stay as they are.
 */
import type { CallStats, ConnectionStats } from "../core/bindings";

/** What a hidden address shows instead. */
export const HIDDEN = "••••";

const IPV6_BRACKETED = /\[[0-9a-fA-F:.%]+\](?::\d+)?/g;
const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g;
// At least two colons, so times like 12:30 are left alone.
const IPV6 = /(?<![\w:])(?:[0-9a-fA-F]{1,4})?(?::[0-9a-fA-F]{0,4}){2,7}(?![\w:])/g;

/** Every IP address in `text` (with its port) as dots. */
export function hideAddresses(text: string): string {
  return text.replace(IPV6_BRACKETED, HIDDEN).replace(IPV4, HIDDEN).replace(IPV6, (m) => (m.replace(/:/g, "").length > 0 ? HIDDEN : m));
}

/** `text` with its addresses hidden when `hide` is on. */
export function shownAddress<T extends string | null | undefined>(text: T, hide: boolean): T {
  return (hide && text ? hideAddresses(text) : text) as T;
}

type Path = Pick<ConnectionStats, "remote" | "relay">;

function hidePath<P extends Path>(p: P): P {
  return { ...p, remote: shownAddress(p.remote, true), relay: shownAddress(p.relay, true) };
}

/** Call stats with every address in them hidden when `hide` is on. */
export function statsShown(s: CallStats, hide: boolean): CallStats {
  if (!hide) return s;
  return { ...hidePath(s), connections: s.connections.map(hidePath) };
}
