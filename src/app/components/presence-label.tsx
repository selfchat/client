import { cn, statusLabel } from "@selfchat/ui";
import type { CustomStatus, Presence } from "../core/api";
import type { GameActivity } from "../core/bindings";
import { statusText } from "./custom-status";
import { PlayingLine } from "./member-doing";

/**
 * A friend's status in words, or the game they're playing, or their custom
 * status when they set one;
 * shimmers while it's still being checked.
 */
export function PresenceLabel({ presence, phone, status, game, className }: { presence: Presence; phone?: boolean; status?: CustomStatus | null; game?: GameActivity | null; className?: string }) {
  const text = statusLabel(presence, phone);
  const custom = presence === "checking" ? null : statusText(status);
  return (
    <span
      className={cn(presence === "checking" && "shimmer-text", className)}
      aria-live="polite"
      data-tooltip={game && custom ? custom : game || custom ? text : undefined}
    >
      {game ? <PlayingLine game={game} /> : (custom ?? text)}
    </span>
  );
}
