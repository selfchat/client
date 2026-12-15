import { AnimatePresence, motion } from "motion/react";
import { fade, pop } from "./motion";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "./icons";
import { cn } from "./cn";
import { useFocusTrap } from "./focus";

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  className,
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const name = useId();
  const about = useId();
  const close = useRef(onClose);
  close.current = onClose;
  useFocusTrap(panel, open);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
    };
    window.addEventListener("keydown", onKey);
    requestAnimationFrame(() => {
      // On a touch screen, focusing a field opens the keyboard over the
      // dialog before you've read it: focus the dialog itself instead.
      const touch = matchMedia("(pointer: coarse)").matches;
      const first = touch ? null : panel.current?.querySelector<HTMLElement>("[data-autofocus], input, textarea");
      (first ?? panel.current)?.focus();
    });
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return createPortal(
    <AnimatePresence>
      {open && (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6">
      <motion.div {...fade} className="absolute inset-0 bg-black/55" onClick={onClose} />
      <motion.div
        {...pop}
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? name : undefined}
        aria-describedby={description ? about : undefined}
        tabIndex={-1}
        className={cn(
          "relative max-h-full w-full max-w-md overflow-x-hidden overflow-y-auto rounded-[18px] border border-line bg-canvas p-5 shadow-pane outline-none sm:p-6",
          className,
        )}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          data-tooltip="Close (Esc)"
          className="absolute top-4 right-4 rounded-lg p-1 text-faint hover:bg-hover hover:text-fg"
        >
          <X className="size-4" />
        </button>
        {title && <h2 id={name} className="pr-8 font-display text-xl font-semibold tracking-tight">{title}</h2>}
        {description && <p id={about} className="mt-1.5 text-muted">{description}</p>}
        <div className={cn(title || description ? "mt-5" : undefined)}>{children}</div>
      </motion.div>
    </div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
