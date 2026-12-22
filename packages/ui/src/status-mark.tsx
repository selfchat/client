import { cn } from "./cn";

/** A status you can pick or see. "invisible" is only ever your own. */
export type ShownStatus = "online" | "away" | "busy" | "offline" | "invisible" | "checking";

/** What each status is called, for tooltips and screen readers. */
export const STATUS_TEXT = {
  online: "Online",
  away: "Away",
  busy: "Do not disturb",
  offline: "Offline",
  invisible: "Invisible",
  checking: "Checking status…",
} as const;

/** The status in words, and where they are: "Online, on phone". */
export function statusLabel(status: ShownStatus, phone = false) {
  return phone && hasPhone(status) ? `${STATUS_TEXT[status]}, on phone` : STATUS_TEXT[status];
}

/** Offline says nothing about where someone was. */
export const hasPhone = (status: ShownStatus) => status === "online" || status === "away" || status === "busy";

const colors: Record<ShownStatus, string> = {
  online: "text-online",
  away: "text-idle",
  busy: "text-dnd",
  offline: "text-offline",
  invisible: "text-offline",
  checking: "text-offline animate-pulse motion-reduce:animate-none",
};

/**
 * The shape of a status, one everywhere: a full disc (Online), a crescent
 * (Away), a disc with a bar (Do not disturb), a ring (Offline) and a broken
 * ring (Invisible), so they read apart without their colours. Someone on
 * their phone gets a little phone in their status's colour instead.
 *
 * Size it with a class: square, or for a phone 2 wide to 3 high.
 */
export function StatusMark({ status, phone = false, className }: { status: ShownStatus; phone?: boolean; className?: string }) {
  const onPhone = phone && hasPhone(status);
  return (
    <svg
      aria-hidden
      viewBox={onPhone ? "0 0 8 12" : "0 0 12 12"}
      className={cn("shrink-0", colors[status], className)}
      fill="currentColor"
      data-status={status}
      data-phone={onPhone || undefined}
    >
      {onPhone ? (
        // The case, with its screen and button cut out.
        <path
          fillRule="evenodd"
          d="M2 0h4a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H2a2 2 0 0 1-2-2V2a2 2 0 0 1 2-2ZM2 1.75a.5.5 0 0 0-.5.5v5.5a.5.5 0 0 0 .5.5h4a.5.5 0 0 0 .5-.5v-5.5a.5.5 0 0 0-.5-.5ZM4 9.3a.9.9 0 1 0 0 1.8.9.9 0 0 0 0-1.8Z"
        />
      ) : status === "away" ? (
        <path d="M4.6.17A6 6 0 1 0 11.83 7.4 5.15 5.15 0 0 1 4.6.17Z" />
      ) : status === "busy" ? (
        <path fillRule="evenodd" d="M6 0a6 6 0 1 1 0 12A6 6 0 0 1 6 0ZM3.5 4.9a1.1 1.1 0 0 0 0 2.2h5a1.1 1.1 0 0 0 0-2.2Z" />
      ) : status === "offline" ? (
        <circle cx="6" cy="6" r="4.75" fill="none" stroke="currentColor" strokeWidth="2.5" />
      ) : status === "invisible" ? (
        <circle cx="6" cy="6" r="4.9" fill="none" stroke="currentColor" strokeWidth="2.2" pathLength="80" strokeDasharray="13 7" strokeDashoffset="-3.5" />
      ) : (
        <circle cx="6" cy="6" r="6" />
      )}
    </svg>
  );
}
