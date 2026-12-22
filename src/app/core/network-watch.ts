/**
 * Tells the core when a phone moves between Wi-Fi and mobile data, or its
 * app comes back to the front. Android doesn't let the core see that for
 * itself, and until it knows, open connections hang and servers look
 * offline.
 */
import { api } from "./api";

/** Starts watching. Returns a function that stops it. Does nothing off Android. */
export function watchNetwork(): () => void {
  if (!/Android/.test(navigator.userAgent)) return () => {};
  const tell = () => {
    // Before there's an account, nothing is connected yet.
    if (navigator.onLine) void api.networkChanged().catch(() => {});
  };
  const shown = () => document.visibilityState === "visible" && tell();
  const connection = (navigator as Navigator & { connection?: EventTarget }).connection;
  window.addEventListener("online", tell);
  connection?.addEventListener("change", tell);
  document.addEventListener("visibilitychange", shown);
  return () => {
    window.removeEventListener("online", tell);
    connection?.removeEventListener("change", tell);
    document.removeEventListener("visibilitychange", shown);
  };
}
