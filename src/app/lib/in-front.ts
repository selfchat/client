import { useEffect, useState } from "react";

/** selfchat is the window you're using: shown, and not behind another app you clicked. */
function inFront(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus();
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
