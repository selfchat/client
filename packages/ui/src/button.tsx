import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "./cn";

type Variant = "primary" | "secondary" | "ghost" | "danger" | "link";
type Size = "sm" | "md" | "lg" | "icon" | "icon-sm";

const variants: Record<Variant, string> = {
  primary: "bg-volt text-on-volt hover:bg-volt-hover font-medium",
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
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = "secondary", size = "md", type = "button", ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      className={cn(
        "inline-flex shrink-0 cursor-default items-center justify-center whitespace-nowrap transition-colors",
        "disabled:pointer-events-none disabled:opacity-45 [&_svg]:size-4 [&_svg]:shrink-0",
        variants[variant],
        variant !== "link" && sizes[size],
        className,
      )}
      {...props}
    />
  ),
);
Button.displayName = "Button";
