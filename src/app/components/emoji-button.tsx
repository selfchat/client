import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Smile } from "@selfchat/ui/icons";
import { AnimatePresence, motion } from "motion/react";
import { cn, popDown, popUp, useFocusBefore } from "@selfchat/ui";
import { EMOJI_PANEL_H, EMOJI_PANEL_W, EmojiPanel } from "./emoji-panel";
import { useCommunityEmoji } from "./community-emoji-context";

/** The picker's size, border included. */
const PICKER_W = EMOJI_PANEL_W;
const PICKER_H = EMOJI_PANEL_H;
/** Space kept between the picker and the window's edges. */
const EDGE = 8;

/**
 * Where a picker floats next to its button, always inside the window:
 * above it (below with `below`), the other way when there's no room. Also
 * closes it on a click outside or Escape, and puts focus back where it was
 * (the message box). Used by the emoji and GIF pickers.
 */
export function usePickerPanel(open: boolean, close: () => void, width: number, height: number, below?: boolean) {
  const box = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; up: boolean } | null>(null);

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
      setPos({ left, top: Math.max(EDGE, top), up });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, below, width, height]);

  const before = useFocusBefore(open);
  useEffect(() => {
    if (!open) return;
    return () => {
      // On a touch screen this would open the keyboard.
      if (matchMedia("(pointer: coarse)").matches) return;
      const now = document.activeElement;
      if (!now || now === document.body || panel.current?.contains(now)) before.current?.focus();
    };
  }, [open, before]);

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
  open: openProp,
  onOpenChange,
}: {
  onPick: (emoji: string) => void;
  label?: string;
  icon?: React.ReactNode;
  className?: string;
  /** Open below the button instead of above. */
  below?: boolean;
  /** Opened from outside (a message's menu), with `onOpenChange` to hear it close. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [own, setOwn] = useState(false);
  const custom = useCommunityEmoji();
  const open = openProp ?? own;
  const setOpen = (v: boolean | ((o: boolean) => boolean)) => {
    const next = typeof v === "function" ? v(open) : v;
    if (next === open) return;
    setOwn(next);
    onOpenChange?.(next);
  };
  const { box, panel, pos } = usePickerPanel(open, () => setOpen(false), PICKER_W, PICKER_H, below);

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-label={label}
        data-tooltip={label}
        aria-expanded={open}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "flex size-9 items-center justify-center rounded-lg text-faint hover:bg-hover hover:text-fg",
          open && "bg-hover text-fg",
          className,
        )}
      >
        {icon ?? <Smile className="size-5" />}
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
          <div style={{ width: PICKER_W - 2, height: PICKER_H - 2, maxWidth: "calc(100vw - 18px)", maxHeight: "calc(100dvh - 18px)" }}>
            <EmojiPanel
              custom={custom ?? undefined}
              onPick={(emoji) => {
                onPick(emoji);
                setOpen(false);
              }}
            />
          </div>
        </motion.div>
      )}
      </AnimatePresence>,
      document.body,
      )}
    </div>
  );
}
