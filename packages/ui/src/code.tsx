import type { ClipboardEvent } from "react";
import { REGEXP_ONLY_DIGITS_AND_CHARS } from "input-otp";
import { InputOTP, InputOTPGroup, InputOTPSeparator, InputOTPSlot } from "./shadcn/input-otp";
import { cn } from "./cn";
import { Minus } from "./icons";

/**
 * Friend codes and device codes: 8 letters and numbers, shown and typed as
 * two blocks of four with a dash between (7KQ2-M9XD).
 */
const HALF = 4;
const LENGTH = HALF * 2;

/** Just the letters and numbers of a code, in capitals: what `CodeInput` holds. */
export function codeChars(text: string): string {
  return text.replace(/[^0-9a-z]/gi, "").toUpperCase();
}

/** A code in its usual form, with the dash: 7KQ2-M9XD. */
export function formatCode(chars: string): string {
  const c = codeChars(chars);
  return c.length > HALF ? `${c.slice(0, HALF)}-${c.slice(HALF)}` : c;
}

/**
 * Typing a code, one box per character. `value` holds just the characters;
 * pasting "7kq2-m9xd" fills every box. `onPasteOther` gets pasted text that
 * isn't a code at all (a link, say), so the screen can take it another way.
 */
export function CodeInput({
  value,
  onChange,
  onComplete,
  onPasteOther,
  autoFocus,
  disabled,
  label,
  className,
}: {
  value: string;
  onChange: (chars: string) => void;
  onComplete?: (chars: string) => void;
  onPasteOther?: (text: string) => void;
  autoFocus?: boolean;
  disabled?: boolean;
  label: string;
  className?: string;
}) {
  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text");
    const chars = codeChars(text);
    if (chars.length === LENGTH && /^[\s0-9a-z-]+$/i.test(text.trim())) {
      e.preventDefault();
      onChange(chars);
      onComplete?.(chars);
    } else if (onPasteOther && text.trim()) {
      e.preventDefault();
      onPasteOther(text.trim());
    }
  };
  return (
    <InputOTP
      maxLength={LENGTH}
      value={value}
      onChange={(v) => onChange(v.toUpperCase())}
      onComplete={onComplete}
      onPaste={onPaste}
      pattern={REGEXP_ONLY_DIGITS_AND_CHARS}
      inputMode="text"
      autoCapitalize="characters"
      autoComplete="one-time-code"
      spellCheck={false}
      autoFocus={autoFocus}
      disabled={disabled}
      aria-label={label}
      containerClassName={className}
    >
      <InputOTPGroup>
        {Array.from({ length: HALF }, (_, i) => (
          <InputOTPSlot key={i} index={i} />
        ))}
      </InputOTPGroup>
      <InputOTPSeparator />
      <InputOTPGroup>
        {Array.from({ length: HALF }, (_, i) => (
          <InputOTPSlot key={i} index={HALF + i} />
        ))}
      </InputOTPGroup>
    </InputOTP>
  );
}

/**
 * Showing a code to read out or type elsewhere: the same blocks as
 * `CodeInput`, larger. Copying it copies the usual form, with the dash.
 */
export function CodeBlocks({ code, size = "lg", className }: { code: string | null; size?: "md" | "lg"; className?: string }) {
  const chars = code ? codeChars(code).padEnd(LENGTH, " ") : " ".repeat(LENGTH);
  const box = cn(
    "flex items-center justify-center border-y border-r border-line bg-surface font-mono font-semibold text-fg first:rounded-l-[10px] first:border-l last:rounded-r-[10px]",
    size === "lg"
      ? "h-[clamp(2.75rem,11vw,3.5rem)] w-[clamp(1.75rem,7.5vw,2.75rem)] text-[clamp(18px,5.5vw,28px)]"
      : "h-11 w-[clamp(1.75rem,8.5vw,2.5rem)] text-[clamp(15px,4.5vw,18px)]",
  );
  const half = (from: number) => (
    <span className="flex min-w-0" aria-hidden>
      {chars
        .slice(from, from + HALF)
        .split("")
        .map((c, i) => (
          <span key={i} className={box}>
            {c.trim() || <span className="text-faint">·</span>}
          </span>
        ))}
    </span>
  );
  return (
    <span
      className={cn("inline-flex max-w-full items-center gap-1.5 sm:gap-2", className)}
      role="img"
      aria-label={code ? `Code ${formatCode(code).split("").join(" ")}` : "Making the code"}
      onCopy={(e) => {
        if (!code) return;
        e.preventDefault();
        e.clipboardData.setData("text/plain", formatCode(code));
      }}
      data-selectable
    >
      {half(0)}
      <Minus className="size-4 text-faint" aria-hidden />
      {half(HALF)}
    </span>
  );
}

