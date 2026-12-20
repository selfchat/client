import { cn } from "./cn";
import { Avatar as AvatarRoot, AvatarBadge, AvatarFallback, AvatarImage } from "./shadcn/avatar";

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}

/** A colour lit from the top left, so a row of initials doesn't look like flat stickers. */
const lit = (color: string) =>
  `linear-gradient(145deg, color-mix(in oklab, ${color} 76%, white), ${color} 52%, color-mix(in oklab, ${color} 88%, black))`;

const sizes = {
  "2xs": "size-4 text-[7px] rounded-full",
  xs: "size-5 text-[9px] rounded-[7px]",
  sm: "size-7 text-[11px] rounded-[9px]",
  md: "size-9 text-[13px] rounded-[12px]",
  lg: "size-14 text-lg rounded-[19px]",
  xl: "size-20 text-2xl rounded-[27px]",
} as const;

/** The status badge, sized to the avatar as shadcn's AvatarBadge is (in
 *  the corner, inside the avatar's box), with a ring cut out of it. */
const dots = {
  "2xs": "size-1.5 ring-1",
  xs: "size-2 ring-[1.5px]",
  sm: "size-2.5 ring-2",
  md: "size-3 ring-2",
  lg: "size-4 ring-[2.5px]",
  xl: "size-5 ring-[3px]",
} as const;

/** What each status dot means, for its tooltip and screen readers. */
export const STATUS_TEXT = {
  online: "Online",
  away: "Away",
  busy: "Do not disturb",
  offline: "Offline",
  checking: "Checking status…",
} as const;

/** Squircle avatar with initials. A role dot, not a coloured name, marks roles. */
export function Avatar({
  name,
  color,
  size = "md",
  status,
  src,
  className,
}: {
  name: string;
  color: string;
  /** A profile picture; initials on the colour when there isn't one. */
  src?: string | null;
  size?: keyof typeof sizes;
  /** Offline shows a grey dot; checking a softly pulsing one. */
  status?: "online" | "away" | "busy" | "offline" | "checking";
  className?: string;
}) {
  return (
    <AvatarRoot className={cn(sizes[size], className)}>
      {src && <AvatarImage src={src} alt="" aria-hidden draggable={false} />}
      <AvatarFallback aria-hidden className="font-display font-semibold" style={{ background: lit(color), color: "#0f1211" }}>
        {initials(name)}
      </AvatarFallback>
      {status && (
        <AvatarBadge
          role="img"
          aria-label={STATUS_TEXT[status]}
          data-tooltip={STATUS_TEXT[status]}
          className={cn(
            // A bigger target than the dot, for its tooltip.
            "after:absolute after:-inset-1.5 after:rounded-full after:content-['']",
            dots[size],
            status === "online" && "bg-success",
            status === "away" && "bg-warning",
            status === "busy" && "bg-danger",
            // Offline is a hollow ring, so it reads apart from the others.
            status === "offline" && "bg-pane shadow-[inset_0_0_0_2px_var(--color-faint)]",
            status === "checking" && "animate-pulse bg-faint/60 motion-reduce:animate-none",
          )}
        >
          {/* Do not disturb: a bar across, as on a road sign. */}
          {status === "busy" && <span className="h-[2px] w-1/2 rounded-full bg-pane" />}
        </AvatarBadge>
      )}
    </AvatarRoot>
  );
}

/** Two overlapping squircles for a group chat. */
export function GroupAvatar({
  people,
  size = "md",
  className,
}: {
  people: { name: string; color: string; avatar?: string | null }[];
  size?: "sm" | "md" | "lg" | "xl";
  className?: string;
}) {
  const [a, b] = [people[0] ?? { name: "?", color: "#6c7168" }, people[1] ?? { name: "+", color: "#3d413c" }];
  const outer = { sm: "size-7", md: "size-9", lg: "size-14", xl: "size-20" }[size];
  const inner = { sm: "xs", md: "sm", lg: "md", xl: "lg" }[size] as keyof typeof sizes;
  return (
    <span className={cn("relative inline-block shrink-0", outer, className)} aria-hidden>
      <Avatar name={a.name} color={a.color} src={a.avatar} size={inner} className="absolute top-0 left-0" />
      <Avatar
        name={b.name}
        color={b.color}
        src={b.avatar}
        size={inner}
        className={cn("absolute right-0 bottom-0 ring-2 ring-pane", (size === "sm" || size === "md") && "rounded-[10px]")}
      />
    </span>
  );
}
