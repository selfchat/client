/**
 * Whether a shared screen is showing motion (a game, a video) or mostly
 * still things (text, a document, a desktop), worked out from the picture
 * itself, on every system and for any app.
 *
 * Each second the sender measures how much of its bitrate the changes
 * between frames took (keyframes left out). A still screen with a
 * blinking cursor uses a few percent; a game or a video fills it. Motion
 * gets smooth frames; still things get sharp text. It switches to motion
 * quickly and back slowly, so a moment of scrolling or a paused video
 * doesn't flip it back and forth (each switch starts the encoder again).
 */

/** At least this busy for MOTION_AFTER seconds in a row: motion. */
export const BUSY = 0.4;
/** Below this for STILL_AFTER seconds in a row: still. */
export const QUIET = 0.12;
export const MOTION_AFTER = 3;
export const STILL_AFTER = 10;

/** How busy one second was: the changes' bits over the bitrate aimed for. */
export function busyness(deltaBytes: number, bitrate: number): number {
  return bitrate > 0 ? (deltaBytes * 8) / bitrate : 0;
}

/** Whether to treat the screen as motion now, given the last seconds' busyness (oldest first). */
export function seemsMotion(motion: boolean, recent: number[]): boolean {
  const last = (n: number) => (recent.length >= n ? recent.slice(-n) : null);
  if (!motion) return last(MOTION_AFTER)?.every((b) => b >= BUSY) ?? false;
  return !(last(STILL_AFTER)?.every((b) => b < QUIET) ?? false);
}
