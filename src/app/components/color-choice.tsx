/**
 * Picking one of the palette's colours, none, or your own (any colour, or a
 * gradient of two): the name colour in Settings › Profile and My messages
 * colour in Settings › Appearance. Each swatch shows the colour as it will
 * look on the theme you're using. Native radio buttons underneath, so arrow
 * keys and screen readers work.
 */
import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Ban, Check, Palette } from "@selfchat/ui/icons";
import { cn, collapse } from "@selfchat/ui";
import { PALETTE, PALETTE_NAMES, isPicked, parseGradient, pickVars, readable } from "../lib/readable-colors";
import { CustomColor } from "./color-picker";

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
  // Your own colour: one that isn't in the palette, or a gradient.
  const custom = isPicked(current) && !choices.some((c) => c.color === current);
  const [editing, setEditing] = useState(false);
  const grad = parseGradient(current);
  return (
    <div>
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
      {choices.map((c) => {
        const on = c.color === current;
        return (
          <label key={c.color ?? "none"} data-tooltip={c.label} className="relative cursor-pointer">
            <input
              type="radio"
              name={name}
              checked={on}
              onChange={() => {
                setEditing(false);
                onChange(c.color);
              }}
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
      <label data-tooltip="Custom colour" className="relative cursor-pointer">
        <input
          type="radio"
          name={name}
          checked={custom || editing}
          onChange={() => {}}
          onClick={() => setEditing((e) => !e)}
          aria-label="Custom colour"
          aria-expanded={editing}
          className="peer sr-only"
        />
        <span
          aria-hidden
          style={
            custom && current
              ? { background: grad ? `linear-gradient(${grad.angle}deg, ${readable(grad.from, "graphite")}, ${readable(grad.to, "graphite")})` : readable(current, "graphite") }
              : { background: "conic-gradient(#ff6b6b, #f2b544, #c8f542, #42d6f5, #9d8cff, #f57cd8, #ff6b6b)" }
          }
          className={cn(
            "flex size-7 items-center justify-center rounded-full text-ground transition-transform hover:scale-110",
            "ring-offset-2 ring-offset-surface peer-focus-visible:ring-2 peer-focus-visible:ring-focus",
            (custom || editing) && "ring-2 ring-fg",
          )}
        >
          {custom ? <Check className="size-3.5" strokeWidth={3} /> : <Palette className="size-3.5 text-white mix-blend-difference" />}
        </span>
      </label>
    </div>
    <AnimatePresence initial={false}>
      {editing && (
        <motion.div key="custom" {...collapse} className="overflow-hidden">
          <CustomColor label={label} value={isPicked(current) ? current : PALETTE[5]} onChange={onChange} />
        </motion.div>
      )}
    </AnimatePresence>
    </div>
  );
}
