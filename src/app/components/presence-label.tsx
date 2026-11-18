import { cn } from "@selfchat/ui";
import type { Presence } from "../core/api";

export const PRESENCE_TEXT: Record<Presence, string> = {
  online: "Online",
  away: "Away",
  busy: "Do not disturb",
  offline: "Offline",
  checking: "Checking status…",
};

/** A friend's status in words; shimmers while it's still being checked. */
export function PresenceLabel({ presence, className }: { presence: Presence; className?: string }) {
  return (
    <span className={cn(presence === "checking" && "shimmer-text", className)} aria-live="polite">
      {PRESENCE_TEXT[presence]}
    </span>
  );
}
