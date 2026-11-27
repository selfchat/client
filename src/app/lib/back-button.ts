/**
 * Android's back button (or back gesture). Something open on top (a
 * picture, a dialog, a menu, a call in full screen) closes first, the way
 * Escape closes it on a computer; then the screen before; and only on the
 * first screen does the app close.
 */
import { isTauri } from "@tauri-apps/api/core";
import { exit, onBackButtonPress } from "@tauri-apps/api/app";

/** Things on top that close on Escape. */
const OPEN_ON_TOP = [
  ".pswp--open", // the picture viewer
  "[role=dialog]",
  "[role=alertdialog]",
  "[role=menu]",
  "[role=listbox]",
  "[data-radix-popper-content-wrapper]",
  "[data-back-closes]", // anything else that closes on Escape
].join(",");

/** Whether something is open on top of the screen. */
export function somethingOnTop(doc: Pick<Document, "querySelector"> = document): boolean {
  return !!doc.querySelector(OPEN_ON_TOP);
}

/** Closes the top thing as Escape would: from the focused element, so the innermost handler gets it first. */
function pressEscape() {
  const target = (document.activeElement as HTMLElement | null) ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
}

/** Starts handling the back button. Returns a function that stops it. Does nothing off Android. */
export function handleBackButton(): () => void {
  if (!isTauri() || !/Android/.test(navigator.userAgent)) return () => {};
  let stop: (() => void) | null = null;
  let stopped = false;
  void onBackButtonPress(({ canGoBack }) => {
    if (somethingOnTop()) pressEscape();
    else if (canGoBack) history.back();
    else void exit(0);
  }).then((listener) => {
    if (stopped) void listener.unregister();
    else stop = () => void listener.unregister();
  });
  return () => {
    stopped = true;
    stop?.();
  };
}
