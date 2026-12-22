import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "./cn";

type Variant = "primary" | "secondary" | "ghost" | "danger" | "link";
type Size = "sm" | "md" | "lg" | "icon" | "icon-sm" | "bar";

const variants: Record<Variant, string> = {
  primary: "bg-volt text-on-volt hover:bg-volt-hover font-medium volt-button",
  secondary: "bg-surface-2 text-fg hover:bg-line border border-line",
  ghost: "text-muted hover:text-fg hover:bg-hover",
  danger: "bg-danger/15 text-danger hover:bg-danger/25",
  link: "text-volt-text underline-offset-4 hover:underline px-0 h-auto",
};

const sizes: Record<Size, string> = {
  sm: "h-7 px-2.5 text-[13px] rounded-lg gap-1.5",
  md: "h-9 px-3.5 text-sm rounded-[10px] gap-2",
  lg: "h-11 px-5 text-[15px] rounded-xl gap-2",
  icon: "size-9 rounded-[10px]",
  "icon-sm": "size-7 rounded-lg",
  /** A header toolbar's icon buttons: clicked often, so a 20 px icon. Lit while what they show is open (`aria-pressed`). */
  bar: "size-8 rounded-lg [&_svg]:size-5 pointer-coarse:size-10 pointer-coarse:[&_svg]:size-6 aria-pressed:selected aria-pressed:text-volt-text",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
}

/** A button's classes, for a link or anything else that should look like one. */
export function buttonClass({ variant = "secondary", size = "md", className }: { variant?: Variant; size?: Size; className?: string } = {}) {
  return cn(
    "inline-flex shrink-0 cursor-pointer items-center justify-center whitespace-nowrap transition-[color,background-color,box-shadow] duration-[120ms]",
    // Pressed, it gives a little.
    variant !== "link" && "active:not-disabled:translate-y-px",
    "disabled:opacity-45 [&_svg]:size-4 [&_svg]:shrink-0",
    variants[variant],
    variant !== "link" && sizes[size],
    className,
  );
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = "secondary", size = "md", type = "button", ...props }, ref) => (
    <button ref={ref} type={type} className={buttonClass({ variant, size, className })} {...props} />
  ),
);
Button.displayName = "Button";
