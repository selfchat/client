import { useCallback, useRef, type RefObject } from "react";

type Placement = "below" | "above" | "side" | "suggestions";

/** Keep the DOM relationship for outside clicks and keyboard navigation.
 * The browser's top layer escapes scrolling panes and transformed parents. */
export function useMenuPosition(
  placement: Placement = "below",
  anchor?: RefObject<HTMLElement | null>,
  menu?: RefObject<HTMLDivElement | null>,
) {
  const cleanup = useRef<() => void>(undefined);
  return useCallback((el: HTMLDivElement | null) => {
    cleanup.current?.();
    cleanup.current = undefined;
    if (menu) menu.current = el;
    const trigger = anchor?.current ?? el?.parentElement;
    if (!el || !trigger) return;
    if (typeof el.showPopover === "function") {
      el.setAttribute("popover", "manual");
      el.showPopover();
    }
    const place = () => {
      const r = trigger.getBoundingClientRect();
      const w = window.innerWidth, h = window.innerHeight;
      const style = el.style;
      Object.assign(style, {
        position: "fixed", inset: "auto", margin: "0", color: "inherit",
        maxWidth: "calc(100vw - 16px)", maxHeight: "calc(100dvh - 16px)", overflow: "auto",
      });
      if (placement === "suggestions") style.width = Math.max(0, r.width - 16) + "px";
      const side = placement === "side";
      const leftward = side && r.right + el.offsetWidth + 12 > w;
      const above = r.top - 12, below = h - r.bottom - 12;
      const up = placement === "above" || placement === "suggestions"
        ? above >= el.offsetHeight || above > below
        : below < el.offsetHeight && above > below;
      if (!side) style.maxHeight = Math.max(0, up ? above : below) + "px";
      const x = side ? (leftward ? r.left - el.offsetWidth - 4 : r.right + 4)
        : placement === "suggestions" ? r.left + 8 : r.right - el.offsetWidth;
      // Beside a row, the first choice sits level with it: 6px up, past the menu's own padding.
      const y = side ? r.top - 6 : up ? r.top - el.offsetHeight - 4 : r.bottom + 4;
      style.left = Math.max(8, Math.min(x, w - el.offsetWidth - 8)) + "px";
      style.top = Math.max(8, Math.min(y, h - el.offsetHeight - 8)) + "px";
      style.transformOrigin = side ? (leftward ? "top right" : "top left") : up ? "bottom right" : "top right";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    observer.observe(trigger);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    cleanup.current = () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      if (typeof el.hidePopover === "function" && el.matches(":popover-open")) el.hidePopover();
    };
  }, [placement, anchor, menu]);
}
