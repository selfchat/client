import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronDown } from "./icons";
import { cn } from "./cn";
import { popDown, popUp } from "./motion";

export interface SelectOption<T> {
  value: T;
  label: string;
}

const GAP = 6;
const EDGE = 8;

/**
 * A dropdown in the app's own style (the system one ignores the theme).
 * Opens below its button, or above when there's no room; works with the
 * keyboard: arrows, Home and End, Enter or Space to pick, Escape to close,
 * and typing a letter jumps to the next option starting with it.
 */
export function Select<T extends string | number>({
  value,
  options,
  onChange,
  label,
  size = "md",
  disabled,
  className,
}: {
  value: T;
  options: readonly SelectOption<T>[];
  onChange: (value: T) => void;
  /** What it chooses, for screen readers. */
  label: string;
  size?: "sm" | "md";
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ right: number; top: number; width: number; height: number; up: boolean } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const current = options.find((o) => o.value === value) ?? options[0];

  const show = () => {
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const pick = (i: number) => {
    const o = options[i];
    if (o) onChange(o.value);
    setOpen(false);
    button.current?.focus();
  };

  // Under the button, or above it when the screen ends first.
  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const r = button.current.getBoundingClientRect();
    const height = Math.min(options.length * 34 + 8, 280);
    const below = window.innerHeight - r.bottom - EDGE - GAP;
    const above = r.top - EDGE - GAP;
    const up = below < height && above > below;
    const available = Math.max(0, Math.min(height, up ? above : below));
    // Lined up with the button's right edge; at least as wide as it, and
    // wider when an option needs it.
    const right = Math.max(EDGE, window.innerWidth - r.right);
    setPos({ right, top: up ? r.top - GAP - available : r.bottom + GAP, width: Math.min(window.innerWidth - 16, Math.max(r.width, 160)), height: available, up });
  }, [open, options.length]);

  useLayoutEffect(() => {
    if (!open || !list.current || !pos) return;
    const right = Math.max(EDGE, Math.min(pos.right, window.innerWidth - list.current.offsetWidth - EDGE));
    if (right !== pos.right) setPos({ ...pos, right });
  }, [open, pos]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!list.current?.contains(t) && !button.current?.contains(t)) setOpen(false);
    };
    const close = () => setOpen(false);
    document.addEventListener("pointerdown", away);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", away);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [open]);

  useEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        show();
      }
      return;
    }
    const last = options.length - 1;
    if (e.key === "ArrowDown") setActive((a) => Math.min(last, a + 1));
    else if (e.key === "ArrowUp") setActive((a) => Math.max(0, a - 1));
    else if (e.key === "Home") setActive(0);
    else if (e.key === "End") setActive(last);
    else if (e.key === "Enter" || e.key === " ") pick(active);
    else if (e.key === "Escape" || e.key === "Tab") {
      if (e.key === "Escape") e.stopPropagation();
      setOpen(false);
      if (e.key === "Tab") return;
    } else if (e.key.length === 1) {
      const k = e.key.toLowerCase();
      const next = options.findIndex((o, i) => i > active && o.label.toLowerCase().startsWith(k));
      const wrap = options.findIndex((o) => o.label.toLowerCase().startsWith(k));
      if (next >= 0 || wrap >= 0) setActive(next >= 0 ? next : wrap);
    } else return;
    e.preventDefault();
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
        className={cn(
          "inline-flex shrink-0 items-center justify-between gap-2 rounded-[10px] border bg-surface text-left text-fg transition-colors",
          size === "md" ? "h-9 min-w-[9rem] px-3 text-[13.5px]" : "h-7 px-2 text-[12.5px]",
          open ? "border-line-strong" : "border-line hover:border-line-strong",
          "disabled:opacity-50",
          className,
        )}
      >
        <span className="truncate">{current?.label}</span>
        <motion.span animate={{ rotate: open ? 180 : 0 }} className="flex text-faint">
          <ChevronDown className={size === "md" ? "size-4" : "size-3.5"} />
        </motion.span>
      </button>
      {createPortal(
        <AnimatePresence>
          {open && pos && (
            <motion.ul
              key="list"
              ref={list}
              id={id}
              role="listbox"
              aria-label={label}
              {...(pos.up ? popUp : popDown)}
              style={{ right: pos.right, top: pos.top, minWidth: pos.width, maxHeight: pos.height, transformOrigin: pos.up ? "bottom right" : "top right" }}
              className="fixed z-[70] max-h-[280px] w-max max-w-[min(360px,calc(100vw-16px))] overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-pane"
            >
              {options.map((o, i) => {
                const selected = o.value === value;
                return (
                  <li
                    key={String(o.value)}
                    id={`${id}-${i}`}
                    data-index={i}
                    role="option"
                    aria-selected={selected}
                    onPointerEnter={() => setActive(i)}
                    onClick={() => pick(i)}
                    className={cn(
                      "flex h-[34px] cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 text-[13.5px]",
                      i === active ? "bg-hover text-fg" : "text-fg/90",
                      selected && "font-medium",
                    )}
                  >
                    <span className="truncate">{o.label}</span>
                    {selected && <Check className="size-4 shrink-0 text-volt-text" />}
                  </li>
                );
              })}
            </motion.ul>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}
