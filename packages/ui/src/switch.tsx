import { cn } from "./cn";

export function Switch({
  checked,
  onCheckedChange,
  disabled,
  label,
  className,
}: {
  checked: boolean;
  onCheckedChange: (v: boolean) => void;
  disabled?: boolean;
  label: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        "relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border transition-colors",
        checked ? "border-volt bg-volt" : "border-line-strong bg-surface-2",
        "disabled:opacity-45",
        className,
      )}
    >
      <span
        className={cn(
          "block size-[18px] rounded-full shadow transition-transform",
          checked ? "translate-x-[18px] bg-on-volt" : "translate-x-[2px] bg-muted",
        )}
      />
    </button>
  );
}
