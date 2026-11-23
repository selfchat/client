/**
 * Where the app is running. iPadOS's web view says it's a Mac, so an iPad
 * is a "Mac" with a touch screen.
 */
const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;

/** iPad, iPhone or Android: no windows to minimise, maximise or close. */
export const isMobileDevice =
  /iPad|iPhone|Android/.test(ua) || (ua.includes("Macintosh") && typeof navigator !== "undefined" && navigator.maxTouchPoints > 1);
