/** A game's picture: its own icon if it's on this computer too, or its letters in its own colour. */
import type { CSSProperties } from "react";
import { cn } from "@selfchat/ui";
import { useGames } from "../core/game-detection";
import { gameColor, gameLetters } from "../lib/game-look";

const sizes = {
  sm: "size-7 rounded-[9px] text-[11px] [&_img]:size-5",
  md: "size-10 rounded-[12px] text-[14px] [&_img]:size-7",
  lg: "size-12 rounded-[14px] text-[16px] [&_img]:size-8",
  xl: "size-16 rounded-[18px] text-[21px] [&_img]:size-11",
} as const;

export function GameTile({ title, icon, size = "md", className }: { title: string; icon?: string | null; size?: keyof typeof sizes; className?: string }) {
  const known = useGames((s) => s.games.find((g) => g.name.toLowerCase() === title.trim().toLowerCase())?.icon);
  const picture = icon ?? known;
  return (
    <span
      aria-hidden
      className={cn(
        // Deeper and bolder than an icon's tile, like a box on a shelf.
        "tint flex shrink-0 items-center justify-center overflow-hidden border border-[color-mix(in_oklab,var(--tint)_55%,transparent)] bg-[linear-gradient(150deg,color-mix(in_oklab,var(--tint)_52%,var(--color-surface)),color-mix(in_oklab,var(--tint)_16%,var(--color-surface)))] font-display font-semibold tracking-tight text-[color-mix(in_oklab,var(--tint)_25%,var(--color-fg))]!",
        sizes[size],
        className,
      )}
      style={{ "--tint": gameColor(title) } as CSSProperties}
    >
      {picture ? <img src={picture} alt="" /> : gameLetters(title)}
    </span>
  );
}
