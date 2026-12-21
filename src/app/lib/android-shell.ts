/**
 * What the Android app's own shell can do for the screens, beyond what
 * Tauri does (MainActivity.kt). Undefined everywhere else.
 */
interface AndroidShell {
  /** Sends the app to the background, as other phone apps do on Back. */
  moveToBack?: () => void;
  /** Shows the app over the whole display, with the screen kept on. */
  setFullScreen?: (on: boolean) => void;
}

export function androidShell(): AndroidShell | undefined {
  return (globalThis as { SelfchatAndroid?: AndroidShell }).SelfchatAndroid;
}
