import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * A touch screen, where focusing a field opens the keyboard over what
 * you're looking at. Only tapping a field, or something that's about
 * writing (Reply, Edit), should do that.
 */
export const TOUCH = typeof window !== "undefined" && matchMedia("(pointer: coarse)").matches;

/** A field you type in. */
export function isTextField(el: Element | null | undefined) {
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && el.isContentEditable);
}

/**
 * Where focus was just before `active` turned on, to put it back later.
 * Noted while rendering: by the time an effect runs, a field with
 * `autoFocus` inside the thing that opened already has it.
 */
export function useFocusBefore(active: boolean) {
  const before = useRef<HTMLElement | null>(null);
  const was = useRef(false);
  if (active && !was.current) before.current = document.activeElement as HTMLElement | null;
  was.current = active;
  return before;
}

/**
 * Keeps Tab and Shift+Tab inside `ref` while `active`, and puts focus back
 * where it was when it closes. For dialogs and popover cards.
 */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, active: boolean) {
  const from = useFocusBefore(active);
  useEffect(() => {
    if (!active) return;
    const before = from.current;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !ref.current) return;
      const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (items.length === 0) {
        e.preventDefault();
        ref.current.focus();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const inside = ref.current.contains(document.activeElement);
      if (e.shiftKey && (document.activeElement === first || !inside)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !inside)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (!(TOUCH && isTextField(before))) before?.focus?.();
    };
  }, [ref, active, from]);
}
