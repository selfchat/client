import { useEffect, useState } from "react";
import { isAndroid } from "./platform";

/**
 * selfchat is the window you're using: shown, and not behind another app you
 * clicked. Android's web view can still say it has the focus behind another
 * app, so never ask for the focus alone.
 */
export function inFront(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus();
}

/**
 * Android's web view may not say it got the focus when you come back to the
 * app, which is what marks a chat read: say it as the app shows. Returns a
 * function that stops it.
 */
export function focusWhenShown(): () => void {
  if (!isAndroid) return () => {};
  const shown = () => document.visibilityState === "visible" && window.dispatchEvent(new Event("focus"));
  document.addEventListener("visibilitychange", shown);
  return () => document.removeEventListener("visibilitychange", shown);
}

/** Whether selfchat is in front, following you switching apps. */
export function useInFront(): boolean {
  const [front, setFront] = useState(inFront);
  useEffect(() => {
    const update = () => setFront(inFront());
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return front;
}
