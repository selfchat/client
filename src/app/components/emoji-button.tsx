import { useEffect, useRef, useState, type CSSProperties } from "react";
import { EmojiPicker } from "frimousse";
import { Smile } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { cn, popDown, popUp } from "@selfchat/ui";

/**
 * The smiley in the chat bar. Opens a searchable emoji picker above it.
 * The emoji list ships with the app (see vite.config.ts), so it works
 * offline.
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
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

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
      <AnimatePresence>
      {open && (
        <motion.div
          {...(below ? popDown : popUp)}
          style={{ transformOrigin: below ? "top right" : "bottom right" }}
          className={cn("absolute right-0 z-40 overflow-hidden", below ? "top-full mt-2" : "bottom-full mb-2", " rounded-[14px] border border-line bg-surface shadow-pane")}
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
      </AnimatePresence>
    </div>
  );
}
