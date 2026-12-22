/**
 * Which communities see when you're online: "Show in communities", and the
 * communities with a choice of their own. The core follows the same rule
 * (`community_status` in selfchat-core's `status.rs`).
 */

export interface OnlinePrivacy {
  onlineTo: "everyone" | "friends" | "nobody";
  /** "Show in communities"; until it's chosen, as Show when I'm online says. */
  onlineInCommunities?: boolean | null;
  communityOnline?: Partial<Record<string, boolean>>;
}

interface Place {
  id: string;
  name: string;
  /** Its community server. */
  address: string;
}

/** The "Show in communities" switch. */
export function onlineInCommunities(p: OnlinePrivacy): boolean {
  return p.onlineTo !== "nobody" && (p.onlineInCommunities ?? p.onlineTo === "everyone");
}

/** The other communities on the same server: it's told one status for all of them. */
export function sameServer<T extends Place>(place: Place, all: T[]): T[] {
  return all.filter((c) => c.address === place.address && c.id !== place.id);
}

/** Whether a community's members see when you're online. Hidden from one on a server is hidden from all there. */
export function onlineIn(p: OnlinePrivacy, place: Place, all: Place[]): boolean {
  if (p.onlineTo === "nobody") return false;
  const usual = onlineInCommunities(p);
  return [place, ...sameServer(place, all)].every((c) => p.communityOnline?.[c.id] ?? usual);
}

/** `communityOnline` with a community shown or hidden, and any others on its server with it. */
export function withOnlineIn(p: OnlinePrivacy, place: Place, all: Place[], on: boolean): Partial<Record<string, boolean>> {
  const next = { ...p.communityOnline };
  for (const c of [place, ...sameServer(place, all)]) {
    // The same as the switch above: no choice of its own, so it follows it.
    if (on === onlineInCommunities(p)) delete next[c.id];
    else next[c.id] = on;
  }
  return next;
}

/** Where you're hidden, for your card: `here` is the community you're looking at. */
export function hiddenFrom(p: OnlinePrivacy, all: Place[], here?: Place | null): "everyone" | "here" | "communities" | null {
  if (p.onlineTo === "nobody") return "everyone";
  if (here) return onlineIn(p, here, all) ? null : "here";
  return all.length > 0 && all.every((c) => !onlineIn(p, c, all)) ? "communities" : null;
}
