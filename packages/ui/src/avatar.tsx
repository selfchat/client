import { cn } from "./cn";

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}

const sizes = {
  xs: "size-5 text-[9px] rounded-[7px]",
  sm: "size-7 text-[11px] rounded-[9px]",
  md: "size-9 text-[13px] rounded-[12px]",
  lg: "size-14 text-lg rounded-[19px]",
  xl: "size-20 text-2xl rounded-[27px]",
} as const;

/** Squircle avatar with initials. A role dot, not a coloured name, marks roles. */
export function Avatar({
  name,
  color,
  size = "md",
  status,
  className,
}: {
  name: string;
  color: string;
  size?: keyof typeof sizes;
  status?: "online" | "away" | "offline";
  className?: string;
}) {
  return (
    <span className={cn("relative inline-flex shrink-0", className)}>
      <span
        aria-hidden
        className={cn("inline-flex items-center justify-center font-display font-semibold", sizes[size])}
        style={{ background: color, color: "#141514" }}
      >
        {initials(name)}
      </span>
      {status && (
        <span
          aria-label={status}
          className={cn(
            "absolute -right-0.5 -bottom-0.5 size-3 rounded-full border-2 border-pane",
            status === "online" && "bg-success",
            status === "away" && "bg-warning",
            status === "offline" && "bg-faint",
          )}
        />
      )}
    </span>
  );
}
