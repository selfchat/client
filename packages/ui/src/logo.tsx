import { cn } from "./cn";

/** Two speech bubbles forming an "s". Volt on graphite. */
export function LogoMark({ className, title = "selfchat" }: { className?: string; title?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn("size-6", className)} role="img" aria-label={title}>
      <path d="M10 3h12a6 6 0 0 1 0 12H10.5L5 19.5V9a6 6 0 0 1 5-6Z" fill="var(--sc-volt)" />
      <path d="M22 29H10a6 6 0 0 1 0-12h11.5l5.5-4.5V23a6 6 0 0 1-5 6Z" fill="var(--sc-volt)" opacity="0.55" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <LogoMark />
      <span className="font-display text-[17px] font-semibold tracking-tight">selfchat</span>
    </span>
  );
}
