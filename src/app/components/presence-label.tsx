import { cn } from "@selfchat/ui";
import type { CustomStatus, Presence } from "../core/api";
import { statusText } from "./custom-status";

export const PRESENCE_TEXT: Record<Presence, string> = {
  online: "Online",
  away: "Away",
  busy: "Do not disturb",
  offline: "Offline",
  checking: "Checking status…",
};

/**
 * A friend's status in words, or their custom status when they set one;
 * shimmers while it's still being checked.
 */
export function PresenceLabel({ presence, status, className }: { presence: Presence; status?: CustomStatus | null; className?: string }) {
  const custom = presence === "checking" ? null : statusText(status);
  return (
    <span className={cn(presence === "checking" && "shimmer-text", className)} aria-live="polite" title={custom ? PRESENCE_TEXT[presence] : undefined}>
      {custom ?? PRESENCE_TEXT[presence]}
    </span>
  );
}
