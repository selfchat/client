import { STATUS_TEXT, cn } from "@selfchat/ui";
import type { CustomStatus, Presence } from "../core/api";
import type { GameActivity } from "../core/bindings";
import { statusText } from "./custom-status";
import { PlayingLine } from "./member-doing";

export const PRESENCE_TEXT: Record<Presence, string> = STATUS_TEXT;

/**
 * A friend's status in words, or the game they're playing, or their custom
 * status when they set one;
 * shimmers while it's still being checked.
 */
export function PresenceLabel({ presence, status, game, className }: { presence: Presence; status?: CustomStatus | null; game?: GameActivity | null; className?: string }) {
  const custom = presence === "checking" ? null : statusText(status);
  return (
    <span
      className={cn(presence === "checking" && "shimmer-text", className)}
      aria-live="polite"
      data-tooltip={game && custom ? custom : game || custom ? PRESENCE_TEXT[presence] : undefined}
    >
      {game ? <PlayingLine game={game} /> : (custom ?? PRESENCE_TEXT[presence])}
    </span>
  );
}
