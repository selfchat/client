/**
 * The short notice when a call's connection gets bad, saying whose side it
 * is when that can be told. Kept apart from the components so `pnpm test:ui`
 * can check it.
 */
import type { CallInfo, CallPerson } from "../core/bindings";
import { whoText } from "./group-call.ts";

/** How long the connection must stay poor before it's mentioned, and fine again before the notice goes. */
export const NOTICE_AFTER_MS = 2000;
export const NOTICE_GONE_AFTER_MS = 3000;

type Quality = Pick<CallInfo, "state" | "group" | "quality" | "reconnecting"> & {
  people: Pick<CallPerson, "identity" | "quality" | "reconnecting">[];
};

/**
 * What to say about the connection now, or null when it's fine. In a group
 * call, one bad connection among good ones is that person's; every one bad
 * is yours. Between two people there's no telling.
 */
export function qualityNotice(call: Quality, name: (identity: string) => string): string | null {
  // Reconnecting has words of its own.
  if (call.state !== "active" || call.reconnecting) return null;
  if (!call.group) return call.quality === "poor" ? "The connection is unstable" : null;
  const known = call.people.filter((p) => !p.reconnecting && p.quality != null);
  const poor = known.filter((p) => p.quality === "poor");
  if (poor.length === 0) return null;
  if (poor.length === known.length) return known.length > 1 ? "Your connection is unstable" : "The connection is unstable";
  if (poor.length === 1) return `${name(poor[0]!.identity)}'s connection is unstable`;
  return `The connection to ${whoText(poor.map((p) => name(p.identity)))} is unstable`;
}
