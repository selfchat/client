import type { CSSProperties, ReactNode } from "react";
import { Radio } from "./icons";
import { cn } from "./cn";

export type DotState = "ok" | "warning" | "problem" | "idle";

export function StatusDot({ state, className }: { state: DotState; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block size-2 shrink-0 rounded-full",
        state === "ok" && "bg-success",
        state === "warning" && "bg-warning",
        state === "problem" && "bg-danger",
        state === "idle" && "bg-faint",
        className,
      )}
    />
  );
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-md border border-line bg-surface-2 px-1 font-mono text-[11px] text-muted",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

/** Shown in the titlebar from every community while you are in a call. */
export function LivePill({ label, onClick }: { label: string; onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex h-7 items-center gap-1.5 rounded-full bg-volt px-3 text-[12px] font-medium text-on-volt hover:bg-volt-hover"
    >
      <Radio className="size-3.5" />
      Live
      <span className="max-w-32 truncate font-normal opacity-75">{label}</span>
    </button>
  );
}

/** A floating pane on the window ground. `main` is the one you read in, a shade lighter than the ones beside it. */
export function Pane({ children, className, style, main = false }: { children: ReactNode; className?: string; style?: CSSProperties; main?: boolean }) {
  return (
    <section
      style={style}
      className={cn("flex min-h-0 flex-col overflow-hidden rounded-pane border border-line shadow-pane", main ? "bg-canvas" : "bg-pane", className)}
    >
      {children}
    </section>
  );
}

export function PaneHeader({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <header className={cn("flex h-13 shrink-0 items-center gap-2 border-b border-line px-4", className)}>
      {children}
    </header>
  );
}

/**
 * Text for something still being checked or waited on ("Connecting…",
 * "Checking"): a light band sweeps across it until it's done. With
 * `active` false it's plain text, so a status can switch without moving.
 */
export function Shimmer({ children, active = true, className }: { children: ReactNode; active?: boolean; className?: string }) {
  return <span className={cn(active && "sc-shimmer", className)}>{children}</span>;
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      aria-label="Loading"
      className={cn("inline-block size-4 animate-spin rounded-full border-2 border-line-strong border-t-volt", className)}
    />
  );
}
