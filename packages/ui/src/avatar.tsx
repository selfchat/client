import { AnimatePresence, motion } from "motion/react";
import { cn } from "./cn";
import { speaking } from "./motion";
import { StatusMark, hasPhone, statusLabel, type ShownStatus } from "./status-mark";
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

/** The status mark, in the corner inside the avatar's box, with a ring cut out around it. */
const dots = {
  "2xs": "size-1.5 ring-1",
  xs: "size-2 ring-[1.5px]",
  sm: "size-[11px] ring-2",
  md: "size-3 ring-2",
  lg: "size-4 ring-[2.5px]",
  xl: "size-5 ring-[3px]",
} as const;

/** The same for a phone, on a rounded backing of its own shape. Bigger than
 *  the marks, so it reads as a phone and not a dot, and a little outside
 *  the corner so it doesn't cover the picture. */
const phones = {
  "2xs": "-right-0.5 -bottom-0.5 h-[9px] w-1.5 rounded-[2px] ring-1",
  xs: "-right-1 -bottom-1 h-3 w-2 rounded-[2.5px] ring-[1.5px]",
  sm: "-right-1 -bottom-1 h-[16.5px] w-[11px] rounded-[3px] ring-2",
  md: "-right-1 -bottom-1 h-[19.5px] w-[13px] rounded-[3.5px] ring-2",
  lg: "-right-1 -bottom-1 h-[27px] w-[18px] rounded-[5px] ring-[2.5px]",
  xl: "-right-1 -bottom-1 h-9 w-6 rounded-[6.5px] ring-[3px]",
} as const;

/** Squircle avatar with initials. A role dot, not a coloured name, marks roles. */
export function Avatar({
  name,
  color,
  size = "md",
  status,
  phone = false,
  src,
  className,
}: {
  name: string;
  color: string;
  /** A profile picture; initials on the colour when there isn't one. */
  src?: string | null;
  size?: keyof typeof sizes;
  /** Drawn by `StatusMark`, the same shapes everywhere. */
  status?: ShownStatus;
  /** They're on a phone and not at a computer: a little phone instead. */
  phone?: boolean;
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
          aria-label={statusLabel(status, phone)}
          data-tooltip={statusLabel(status, phone)}
          className={cn(
            // A bigger target than the mark, for its tooltip.
            "bg-pane after:absolute after:-inset-1.5 after:rounded-full after:content-['']",
            phone && hasPhone(status) ? phones[size] : dots[size],
          )}
        >
          <StatusMark status={status} phone={phone} className="size-full" />
        </AvatarBadge>
      )}
    </AvatarRoot>
  );
}

/** The ring's corners run alongside the picture's, a gap away. */
const rings = {
  "2xs": ["-inset-[2px] rounded-full", "border-[1.5px]"],
  xs: ["-inset-[4px] rounded-[11px]", "border-2"],
  sm: ["-inset-[4px] rounded-[13px]", "border-2"],
  md: ["-inset-[4px] rounded-[16px]", "border-2"],
  lg: ["-inset-[6px] rounded-[25px]", "border-[2.5px]"],
  xl: ["-inset-[7px] rounded-[34px]", "border-[3px]"],
} as const;

/**
 * Around an `Avatar` of the same size, in a `relative` box, while its person
 * talks: a ring with a soft glow, and ripples going out from big pictures.
 */
export function SpeakingRing({ on, size = "md" }: { on: boolean; size?: keyof typeof sizes }) {
  const big = size === "lg" || size === "xl";
  const [place, line] = rings[size];
  return (
    <AnimatePresence initial={false}>
      {on && (
        <motion.span key="speaking" {...speaking} aria-hidden className={cn("pointer-events-none absolute", place)}>
          {big && (
            <>
              <span className="sc-ripple absolute inset-0 rounded-[inherit] border-2 border-speaking" />
              <span className="sc-ripple absolute inset-0 rounded-[inherit] border-2 border-speaking [animation-delay:0.9s]" />
            </>
          )}
          <span
            className={cn(
              "absolute inset-0 rounded-[inherit] border-speaking",
              line,
              big
                ? "shadow-[0_0_22px_color-mix(in_oklab,var(--sc-speaking)_45%,transparent)]"
                : "shadow-[0_0_8px_color-mix(in_oklab,var(--sc-speaking)_50%,transparent)]",
            )}
          />
        </motion.span>
      )}
    </AnimatePresence>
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
