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

/**
 * Back on the first screen sends the app to the background, like other
 * phone apps, so the background connection keeps running. Closes the app
 * only where the phone's shell can't do that.
 */
function moveToBack() {
  const shell = (window as unknown as { SelfchatAndroid?: { moveToBack?: () => void } }).SelfchatAndroid;
  if (shell?.moveToBack) shell.moveToBack();
  else void exit(0);
}

/**
 * Where Back goes on the screen shown now, when that isn't simply the page
 * before: "done" when it went somewhere, "leave" on the first screen.
 */
type BackStep = () => "done" | "leave";
let step: BackStep | null = null;

/** Sets what Back does on this screen. Returns a function that takes it away again. */
export function setBackStep(next: BackStep): () => void {
  step = next;
  return () => {
    if (step === next) step = null;
  };
}

/** Goes back a step on this screen, for its own back button. */
export function stepBack() {
  step?.();
}

/** Starts handling the back button. Returns a function that stops it. Does nothing off Android. */
export function handleBackButton(): () => void {
  if (!isTauri() || !/Android/.test(navigator.userAgent)) return () => {};
  let stop: (() => void) | null = null;
  let stopped = false;
  void onBackButtonPress(({ canGoBack }) => {
    if (somethingOnTop()) return pressEscape();
    const went = step?.();
    if (went === "done") return;
    if (!went && canGoBack) history.back();
    else moveToBack();
  }).then((listener) => {
    if (stopped) void listener.unregister();
    else stop = () => void listener.unregister();
  });
  return () => {
    stopped = true;
    stop?.();
  };
}

/** How far from the left edge a back swipe starts, and how far it goes. */
const EDGE_PX = 28;
const SWIPE_PX = 72;

/**
 * Swiping in from the left edge of a phone's screen goes back, like the
 * back button: closes what's on top, else the screen before. For phones
 * without a back button (iPhone) and anyone used to the gesture. Returns a
 * function that stops it. Touch screens only.
 */
export function handleEdgeSwipe(onBack: () => void = goBack): () => void {
  if (typeof window === "undefined" || !matchMedia("(pointer: coarse)").matches) return () => {};
  let start: { x: number; y: number; id: number } | null = null;
  const down = (e: PointerEvent) => {
    start = e.pointerType === "touch" && e.clientX <= EDGE_PX ? { x: e.clientX, y: e.clientY, id: e.pointerId } : null;
  };
  const up = (e: PointerEvent) => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x;
    const dy = Math.abs(e.clientY - start.y);
    start = null;
    if (dx >= SWIPE_PX && dy < dx / 2) onBack();
  };
  const cancel = () => (start = null);
  window.addEventListener("pointerdown", down, { passive: true });
  window.addEventListener("pointerup", up, { passive: true });
  window.addEventListener("pointercancel", cancel, { passive: true });
  return () => {
    window.removeEventListener("pointerdown", down);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
  };
}

/** Back, as the back button does it, without closing the app. */
function goBack() {
  if (somethingOnTop()) pressEscape();
  // Screens with their own step follow the finger themselves.
  else if (!step && history.length > 1) history.back();
}
