import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { cn } from "@selfchat/ui";

/**
 * A side pane you can make wider or narrower by dragging its right edge
 * (or with the arrow keys on the edge). Double-click the edge to go back to
 * the usual width. Remembered on this device only: a laptop and a big
 * monitor want different widths.
 */
export function usePaneWidth(key: string, initial: number, min: number, max: number) {
  const storageKey = `selfchat.paneWidth.${key}`;
  const clamp = useCallback((w: number) => Math.round(Math.min(max, Math.max(min, w))), [min, max]);
  const [width, setWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(storageKey));
      return saved ? clamp(saved) : initial;
    } catch {
      return initial;
    }
  });
  const save = useCallback(
    (w: number) => {
      const next = clamp(w);
      setWidth(next);
      try {
        if (next === initial) localStorage.removeItem(storageKey);
        else localStorage.setItem(storageKey, String(next));
      } catch {
        // Not remembered; it still applies now.
      }
    },
    [clamp, initial, storageKey],
  );
  return { width, setWidth: save, reset: () => save(initial), min, max };
}

export function PaneResizeHandle({
  label,
  pane,
}: {
  label: string;
  pane: ReturnType<typeof usePaneWidth>;
}) {
  const start = useRef<{ x: number; width: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { x: e.clientX, width: pane.width };
    setDragging(true);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    // The app may be zoomed (Text size): pointer moves are in screen pixels.
    const zoom = Number(document.documentElement.style.zoom) || 1;
    pane.setWidth(start.current.width + (e.clientX - start.current.x) / zoom);
  };
  const up = () => {
    start.current = null;
    setDragging(false);
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 40 : 10;
    if (e.key === "ArrowLeft") pane.setWidth(pane.width - step);
    else if (e.key === "ArrowRight") pane.setWidth(pane.width + step);
    else if (e.key === "Home") pane.setWidth(pane.min);
    else if (e.key === "End") pane.setWidth(pane.max);
    else return;
    e.preventDefault();
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={pane.width}
      aria-valuemin={pane.min}
      aria-valuemax={pane.max}
      tabIndex={0}
      data-tooltip={dragging ? undefined : "Drag to resize, double-click to reset"}
      data-tooltip-side="right"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onDoubleClick={pane.reset}
      onKeyDown={key}
      className={cn(
        "group/resize relative z-10 -mx-[5px] w-[10px] shrink-0 cursor-col-resize touch-none outline-none max-md:hidden",
        dragging && "select-none",
      )}
    >
      <span
        className={cn(
          "absolute inset-y-3 left-1/2 w-[3px] -translate-x-1/2 rounded-full",
          dragging ? "bg-volt" : "group-hover/resize:bg-line-strong group-focus-visible/resize:bg-volt",
        )}
      />
    </div>
  );
}
