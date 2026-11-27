/**
 * A name shown as a heading with a pencil; click it to edit in place.
 * Enter or ✓ saves, Escape or ✕ cancels. Used for your username and for
 * your mailboxes' names.
 */
import { useState, type ReactNode } from "react";
import { Check, Pencil, X } from "@selfchat/ui/icons";
import { Button, Input, cn } from "@selfchat/ui";

export function InlineEdit({
  value,
  label,
  onSave,
  placeholder,
  maxLength = 64,
  allowEmpty = false,
  disabled = false,
  disabledHint,
  className,
  error,
  compact = false,
}: {
  value: string;
  /** What it is, for screen readers and the tooltip: "username", "mailbox name". */
  label: string;
  /** Saves the trimmed text ("" only with `allowEmpty`). */
  onSave: (next: string) => void | Promise<unknown>;
  placeholder?: string;
  maxLength?: number;
  allowEmpty?: boolean;
  disabled?: boolean;
  /** Why it can't be changed, as the tooltip. */
  disabledHint?: string;
  /** Text size and weight of the heading and the box. */
  className?: string;
  error?: ReactNode;
  /** A name inside a list row: body text and a small box, not a heading. */
  compact?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const save = async () => {
    const next = draft.trim();
    if (next !== value && (next || allowEmpty)) await onSave(next);
    setEditing(false);
  };

  if (editing)
    return (
      <form
        className="flex flex-col gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="flex items-center gap-1.5">
          <Input
            autoFocus
            aria-label={label}
            maxLength={maxLength}
            placeholder={placeholder}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setEditing(false)}
            onFocus={(e) => e.target.select()}
            className={cn(
              compact ? "h-8 max-w-[260px] text-[13.5px]" : "-my-1 h-9 max-w-[320px] font-display text-lg font-semibold",
              className,
            )}
          />
          <Button size={compact ? "icon-sm" : "icon"} variant="primary" type="submit" aria-label={`Save ${label}`} disabled={!draft.trim() && !allowEmpty}>
            <Check />
          </Button>
          <Button size={compact ? "icon-sm" : "icon"} variant="ghost" type="button" aria-label="Cancel" onClick={() => setEditing(false)}>
            <X />
          </Button>
        </div>
        {error && <span className="text-[13px] text-danger">{error}</span>}
      </form>
    );

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => {
        setDraft(value);
        setEditing(true);
      }}
      className="group flex max-w-full items-center gap-2 text-left disabled:cursor-default"
      aria-label={value ? `${label}: ${value}. Change it` : `Add a ${label}`}
      data-tooltip={disabled ? disabledHint : `Change the ${label}`}
    >
      <span className={cn("truncate", compact ? "font-medium" : "font-display font-semibold tracking-tight", !value && "text-muted", className)}>
        {value || placeholder}
      </span>
      {!disabled && <Pencil className={cn("shrink-0 text-faint group-hover:text-fg", compact ? "size-3.5" : "size-4")} />}
    </button>
  );
}
