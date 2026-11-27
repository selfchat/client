/**
 * A row too wide for its space, like the GIF categories: arrows at either
 * end while there's more that way, click and drag to scroll it with a
 * mouse, and the mouse wheel scrolls it sideways. Touch and trackpads
 * scroll it as usual.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ChevronLeft, ChevronRight } from "@selfchat/ui/icons";
import { cn, fade } from "@selfchat/ui";

/** How far the mouse moves before a press becomes a drag (so clicks still click). */
const DRAG_PX = 5;

export function ScrollRow({ children, label, className }: { children: ReactNode; label: string; className?: string }) {
  const row = useRef<HTMLDivElement>(null);
  const [ends, setEnds] = useState({ left: false, right: false });
  const drag = useRef<{ x: number; scroll: number; moved: boolean; id: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  /** Set for a moment after a drag ends, so the click that follows it is dropped. */
  const justDragged = useRef(false);

  const measure = useCallback(() => {
    const el = row.current;
    if (!el) return;
    setEnds({ left: el.scrollLeft > 1, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 1 });
  }, []);

  useEffect(() => {
    const el = row.current;
    if (!el) return;
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    // The mouse wheel goes sideways here; leave sideways wheels and trackpads alone.
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || el.scrollWidth <= el.clientWidth) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      seen.disconnect();
      el.removeEventListener("wheel", wheel);
    };
  }, [measure]);

  const page = (dir: -1 | 1) => row.current?.scrollBy({ left: dir * row.current.clientWidth * 0.7, behavior: "smooth" });

  return (
    <div className={cn("relative shrink-0", className)}>
      <div
        ref={row}
        role="tablist"
        aria-label={label}
        onScroll={measure}
        onPointerDown={(e) => {
          if (e.pointerType !== "mouse" || e.button !== 0) return;
          drag.current = { x: e.clientX, scroll: row.current?.scrollLeft ?? 0, moved: false, id: e.pointerId };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || !row.current) return;
          const dx = e.clientX - d.x;
          if (!d.moved && Math.abs(dx) < DRAG_PX) return;
          if (!d.moved) {
            d.moved = true;
            setDragging(true);
            row.current.setPointerCapture(d.id);
          }
          row.current.scrollLeft = d.scroll - dx;
        }}
        onPointerUp={() => {
          if (drag.current?.moved) {
            justDragged.current = true;
            setTimeout(() => (justDragged.current = false), 0);
          }
          drag.current = null;
          setDragging(false);
        }}
        onPointerCancel={() => {
          drag.current = null;
          setDragging(false);
        }}
        // A drag isn't a click on whatever it started on.
        onClickCapture={(e) => {
          if (justDragged.current) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
        className={cn("flex gap-1 overflow-x-auto px-2 pt-2 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden", dragging && "cursor-grabbing select-none")}
      >
        {children}
      </div>
      <AnimatePresence>
        {ends.left && (
          <motion.div key="left" {...fade} className="pointer-events-none absolute inset-y-0 left-0 flex items-center bg-gradient-to-r from-pane via-pane/90 to-transparent pt-1 pr-6 pl-1">
            <button
              type="button"
              tabIndex={-1}
              aria-label="Scroll left"
              onClick={() => page(-1)}
              className="pointer-events-auto flex size-6 items-center justify-center rounded-full border border-line bg-surface text-muted shadow-pane hover:text-fg"
            >
              <ChevronLeft className="size-3.5" />
            </button>
          </motion.div>
        )}
        {ends.right && (
          <motion.div key="right" {...fade} className="pointer-events-none absolute inset-y-0 right-0 flex items-center bg-gradient-to-l from-pane via-pane/90 to-transparent pt-1 pr-1 pl-6">
            <button
              type="button"
              tabIndex={-1}
              aria-label="Scroll right"
              onClick={() => page(1)}
              className="pointer-events-auto flex size-6 items-center justify-center rounded-full border border-line bg-surface text-muted shadow-pane hover:text-fg"
            >
              <ChevronRight className="size-3.5" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
