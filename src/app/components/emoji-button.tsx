import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { EmojiPicker } from "frimousse";
import { Smile } from "@selfchat/ui/icons";
import { AnimatePresence, motion } from "motion/react";
import { cn, popDown, popUp } from "@selfchat/ui";

/** The picker's size, border included. */
const PICKER_W = 354;
const PICKER_H = 382;
/** Space kept between the picker and the window's edges. */
const EDGE = 8;

/**
 * Where a picker floats next to its button, always inside the window:
 * above it (below with `below`), the other way when there's no room. Also
 * closes it on a click outside or Escape. Used by the emoji and GIF pickers.
 */
export function usePickerPanel(open: boolean, close: () => void, width: number, height: number, below?: boolean) {
  const box = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // `bottom` (from the window's bottom edge) keeps a panel shorter than
  // `height` right above its button when it opens upward.
  const [pos, setPos] = useState<{ left: number; top: number; bottom: number; up: boolean } | null>(null);

  // Line up the right edges, then keep it inside the window.
  useLayoutEffect(() => {
    if (!open) return setPos(null);
    const place = () => {
      const r = box.current?.getBoundingClientRect();
      if (!r) return;
      const left = Math.max(EDGE, Math.min(r.right - width, window.innerWidth - width - EDGE));
      const roomAbove = r.top - EDGE - 8 >= height;
      const roomBelow = window.innerHeight - r.bottom - EDGE - 8 >= height;
      const up = below ? !roomBelow && roomAbove : roomAbove || !roomBelow;
      const top = up ? Math.max(EDGE, r.top - 8 - height) : Math.min(r.bottom + 8, window.innerHeight - height - EDGE);
      setPos({ left, top, bottom: window.innerHeight - r.top + 8, up });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, below, width, height]);

  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!box.current?.contains(t) && !panel.current?.contains(t)) closeRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeRef.current();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return { box, panel, pos };
}

/**
 * The smiley in the chat bar. Opens a searchable emoji picker above it.
 * The emoji list ships with the app (see vite.config.ts), so it works
 * offline. The picker floats over everything, next to its button but
 * always inside the window, so it's never cut off.
 */
export function EmojiButton({
  onPick,
  label = "Emoji",
  icon,
  className,
  below,
  onOpenChange,
}: {
  onPick: (emoji: string) => void;
  label?: string;
  icon?: React.ReactNode;
  className?: string;
  /** Open below the button instead of above. */
  below?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpenState] = useState(false);
  const setOpen = (v: boolean | ((o: boolean) => boolean)) =>
    setOpenState((o) => {
      const next = typeof v === "function" ? v(o) : v;
      if (next !== o) onOpenChange?.(next);
      return next;
    });
  const { box, panel, pos } = usePickerPanel(open, () => setOpen(false), PICKER_W, PICKER_H, below);

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-label={label}
        data-tooltip={label}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "flex size-8 items-center justify-center rounded-lg text-faint hover:bg-hover hover:text-fg",
          open && "bg-hover text-fg",
          className,
        )}
      >
        {icon ?? <Smile className="size-4" />}
      </button>
      {createPortal(
      <AnimatePresence>
      {open && pos && (
        <motion.div
          ref={panel}
          {...(pos.up ? popUp : popDown)}
          style={{ left: pos.left, top: pos.top, transformOrigin: pos.up ? "bottom right" : "top right" }}
          className="fixed z-50 overflow-hidden rounded-[14px] border border-line bg-surface shadow-pane"
        >
          <EmojiPicker.Root
            emojibaseUrl="/emojibase"
            columns={8}
            onEmojiSelect={({ emoji }) => {
              onPick(emoji);
              setOpen(false);
            }}
            className="isolate flex h-[380px] w-[352px] flex-col"
            style={{ "--frimousse-emoji-font": "var(--font-emoji)" } as CSSProperties}
          >
            <EmojiPicker.Search
              autoFocus
              placeholder="Search emoji"
              className="z-10 mx-2 mt-2 h-8 appearance-none rounded-lg border border-line bg-surface-2 px-2.5 text-[13px] text-fg outline-none placeholder:text-faint focus:border-line-strong"
            />
            <EmojiPicker.Viewport className="relative flex-1 outline-hidden">
              <EmojiPicker.Loading className="absolute inset-0 flex items-center justify-center text-[13px] text-faint">
                Loading…
              </EmojiPicker.Loading>
              <EmojiPicker.Empty className="absolute inset-0 flex items-center justify-center text-[13px] text-faint">
                No emoji found.
              </EmojiPicker.Empty>
              <EmojiPicker.List
                className="pb-1.5 select-none"
                components={{
                  CategoryHeader: ({ category, ...props }) => (
                    <div className="bg-surface px-3 pt-3 pb-1.5 text-[11.5px] font-medium text-faint" {...props}>
                      {category.label}
                    </div>
                  ),
                  Row: ({ children, ...props }) => (
                    <div className="scroll-my-1.5 px-1.5" {...props}>
                      {children}
                    </div>
                  ),
                  Emoji: ({ emoji, ...props }) => (
                    <button
                      className="flex size-10 items-center justify-center rounded-lg text-[28px] leading-none data-[active]:bg-hover"
                      {...props}
                    >
                      {emoji.emoji}
                    </button>
                  ),
                }}
              />
            </EmojiPicker.Viewport>
          </EmojiPicker.Root>
        </motion.div>
      )}
      </AnimatePresence>,
      document.body,
      )}
    </div>
  );
}
