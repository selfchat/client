/**
 * Picking one of the palette's colours, or none: the name colour in
 * Settings › Profile and My messages colour in Settings › Appearance. Each
 * swatch shows the colour as it will look on the theme you're using.
 * Native radio buttons underneath, so arrow keys and screen readers work.
 */
import { Ban, Check } from "@selfchat/ui/icons";
import { cn } from "@selfchat/ui";
import { PALETTE, PALETTE_NAMES, pickVars } from "../lib/readable-colors";

export function ColorChoice({
  name,
  label,
  value,
  onChange,
  none,
}: {
  /** The radio group's name, unique on the page. */
  name: string;
  /** What the group is, for screen readers. */
  label: string;
  value: string | null;
  onChange: (color: string | null) => void;
  /** The words for no colour: "Usual colour", "No colour". */
  none: string;
}) {
  const current = value?.toLowerCase() ?? null;
  const choices: { color: string | null; label: string }[] = [
    { color: null, label: none },
    ...PALETTE.map((c) => ({ color: c, label: PALETTE_NAMES[c] })),
  ];
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
      {choices.map((c) => {
        const on = c.color === current;
        return (
          <label key={c.color ?? "none"} data-tooltip={c.label} className="relative cursor-pointer">
            <input
              type="radio"
              name={name}
              checked={on}
              onChange={() => onChange(c.color)}
              aria-label={c.label}
              className="peer sr-only"
            />
            <span
              aria-hidden
              style={pickVars(c.color, "--swatch")}
              className={cn(
                "flex size-7 items-center justify-center rounded-full transition-transform hover:scale-110",
                "ring-offset-2 ring-offset-surface peer-focus-visible:ring-2 peer-focus-visible:ring-focus",
                c.color ? "bg-(--swatch) text-ground [[data-theme=paper]_&]:bg-(--swatch-paper)" : "border border-line-strong bg-surface-2 text-faint",
                on && "ring-2 ring-fg",
              )}
            >
              {on ? <Check className="size-3.5" strokeWidth={3} /> : !c.color && <Ban className="size-3.5" />}
            </span>
          </label>
        );
      })}
    </div>
  );
}
