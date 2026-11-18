import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";
import { cn } from "./cn";
import { ease } from "./motion";

/**
 * Tooltips for the whole app. Give any element `data-tooltip="Text"` (and
 * optionally `data-tooltip-side="bottom" | "left" | "right"`); mount
 * `<TooltipLayer />` once.
 *
 * - Shows after a short hover, at once when moving between tooltips, and
 *   when the element gets keyboard focus.
 * - Works on disabled buttons (they still receive pointer events).
 * - Stays on screen: flips to the other side and slides along the edge.
 * - Hides on click, scroll, Escape or leaving.
 *
 * Use it instead of the `title` attribute, which shows late, can't be
 * styled, and doesn't appear for keyboard users.
 */
const SHOW_AFTER_MS = 400;
/** Moving to another tooltip within this long shows it at once. */
const WARM_MS = 600;
const GAP = 8;
const EDGE = 8;

type Side = "top" | "bottom" | "left" | "right";

interface Tip {
  el: HTMLElement;
  text: string;
  side: Side;
}

function tipOf(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? (target.closest("[data-tooltip]") as HTMLElement | null) : null;
}

export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastHidden = useRef(0);

  useEffect(() => {
    const clear = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
    const show = (el: HTMLElement, now: boolean) => {
      const text = el.dataset.tooltip?.trim();
      if (!text) return;
      clear();
      const open = () => setTip({ el, text, side: (el.dataset.tooltipSide as Side) || "top" });
      if (now || Date.now() - lastHidden.current < WARM_MS) open();
      else timer.current = setTimeout(open, SHOW_AFTER_MS);
    };
    const hide = () => {
      clear();
      setTip((t) => {
        if (t) lastHidden.current = Date.now();
        return null;
      });
    };

    const over = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const el = tipOf(e.target);
      setTip((t) => (t && t.el !== el ? null : t));
      if (el) show(el, false);
      else clear();
    };
    const out = (e: PointerEvent) => {
      const from = tipOf(e.target);
      const to = tipOf(e.relatedTarget);
      if (from && from !== to) hide();
    };
    const focus = (e: FocusEvent) => {
      const el = tipOf(e.target);
      if (el && (e.target as Element).matches(":focus-visible")) show(el, true);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") hide();
    };

    document.addEventListener("pointerover", over);
    document.addEventListener("pointerout", out);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", hide);
    document.addEventListener("keydown", key);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("blur", hide);
    return () => {
      clear();
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerout", out);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("keydown", key);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("blur", hide);
    };
  }, []);

  // Hide if the element goes away or its text changes underneath us.
  useEffect(() => {
    if (!tip) return;
    const check = setInterval(() => {
      if (!tip.el.isConnected || !tip.el.dataset.tooltip) setTip(null);
    }, 250);
    return () => clearInterval(check);
  }, [tip]);

  return tip ? createPortal(<Bubble tip={tip} />, document.body) : null;
}

function Bubble({ tip }: { tip: Tip }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const a = tip.el.getBoundingClientRect();
    const w = box.offsetWidth;
    const h = box.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const fits: Record<Side, boolean> = {
      top: a.top - GAP - h >= EDGE,
      bottom: a.bottom + GAP + h <= vh - EDGE,
      left: a.left - GAP - w >= EDGE,
      right: a.right + GAP + w <= vw - EDGE,
    };
    const flip: Record<Side, Side> = { top: "bottom", bottom: "top", left: "right", right: "left" };
    const side = fits[tip.side] ? tip.side : fits[flip[tip.side]] ? flip[tip.side] : tip.side;
    let left: number;
    let top: number;
    if (side === "top" || side === "bottom") {
      left = a.left + a.width / 2 - w / 2;
      top = side === "top" ? a.top - GAP - h : a.bottom + GAP;
    } else {
      top = a.top + a.height / 2 - h / 2;
      left = side === "left" ? a.left - GAP - w : a.right + GAP;
    }
    setPos({
      left: Math.round(Math.min(Math.max(left, EDGE), vw - EDGE - w)),
      top: Math.round(Math.min(Math.max(top, EDGE), vh - EDGE - h)),
    });
  }, [tip]);

  return (
    <motion.div
      ref={ref}
      role="tooltip"
      initial={{ opacity: 0, scale: 0.96 }}
      animate={pos ? { opacity: 1, scale: 1, transition: ease } : { opacity: 0, scale: 0.96 }}
      className={cn(
        "pointer-events-none fixed z-[100] max-w-64 rounded-lg border border-line-strong bg-surface-2 px-2 py-1",
        "text-[12px] leading-snug text-fg shadow-pane",
      )}
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
    >
      {tip.text}
    </motion.div>
  );
}
