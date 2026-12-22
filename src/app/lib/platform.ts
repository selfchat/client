/**
 * Where the app is running. iPadOS's web view says it's a Mac, so an iPad
 * is a "Mac" with a touch screen.
 */
const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;

/** An iPad, which says it's a Mac but has a touch screen. */
export const isIpad =
  /iPad/.test(ua) || (ua.includes("Macintosh") && typeof navigator !== "undefined" && navigator.maxTouchPoints > 1);

/** An Android phone or tablet. */
export const isAndroid = /Android/.test(ua);

/** iPad, iPhone or Android: no windows to minimise, maximise or close. */
export const isMobileDevice = isIpad || /iPhone|Android/.test(ua);

/** What to call what the app runs on: "this computer", or "this device" on a phone or tablet. */
export const deviceWord = isMobileDevice ? "device" : "computer";

/** A Mac computer (not an iPad): the system draws the window buttons on the left. */
export const isMacDesktop = !isIpad && /Macintosh|Mac OS X/.test(ua);
