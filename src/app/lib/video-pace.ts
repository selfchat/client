/**
 * Even timing for video, on the way out and on the way in. No app
 * imports, so tests and the browser preview can use it.
 *
 * Out (`Pace`): which captured frames to encode for a frame rate. A frame
 * is taken when it's at most a quarter of a frame early, and the next is
 * due one frame after the last was due, not after it came: a game drawing
 * 144 frames a second, shared at 60, sends 60 at an even beat instead of
 * the 40 or so that waiting a whole frame after each one gave.
 *
 * In (`Playout`): when to show each frame that arrived. Frames cross the
 * network unevenly, so showing each the moment it's decoded makes motion
 * stutter even when none are lost. Each frame is shown at its capture time
 * plus the quickest any recent frame took to arrive, plus a small margin
 * that grows with how uneven arrivals have been lately (and shrinks again
 * slowly). On a steady connection the margin stays near nothing; it never
 * holds a frame back more than `MAX_MARGIN_MS`.
 */

export class Pace {
  private due: number | null = null;

  /** Whether to take a frame that came at `now` (ms), at one every `everyMs`. */
  take(now: number, everyMs: number): boolean {
    const due = this.due;
    if (due !== null && now + everyMs / 4 < due) return false;
    // Far behind (nothing came for a while): start again from now.
    this.due = due === null || now > due + everyMs ? now + everyMs : due + everyMs;
    return true;
  }

  /** Starts again, as if no frame had come. */
  reset() {
    this.due = null;
  }
}

/** How far back arrivals are remembered. */
const WINDOW_MS = 2000;
/** The most a frame is held back to even things out. */
export const MAX_MARGIN_MS = 60;
/** A jump this big in how late frames come means the sender's clock started again. */
const JUMP_MS = 1000;

export class Playout {
  /** Recent frames: when they arrived, and how late compared with their capture time. */
  private recent: { at: number; late: number }[] = [];
  private margin = 0;

  /**
   * A frame captured at `captureMs` (the sender's clock) arrived at `now`
   * (ours). Returns when to show it, on our clock.
   */
  arrived(captureMs: number, now: number): number {
    const late = now - captureMs;
    const quickest = this.quickest();
    if (quickest !== null && Math.abs(late - quickest) > JUMP_MS) {
      // A new capture, or the sender's clock changed: start afresh.
      this.recent = [];
      this.margin = 0;
    }
    this.recent.push({ at: now, late });
    while (this.recent.length > 0 && this.recent[0]!.at < now - WINDOW_MS) this.recent.shift();
    const base = this.quickest()!;
    // How much later than the quickest most frames come: the 90th percentile.
    const spread = this.recent.map((r) => r.late - base).sort((a, b) => a - b);
    const wanted = Math.min(MAX_MARGIN_MS, spread[Math.floor((spread.length - 1) * 0.9)] ?? 0);
    // Up at once when things get uneven; down slowly, so it doesn't see-saw.
    this.margin = wanted > this.margin ? wanted : this.margin + (wanted - this.margin) * 0.02;
    return captureMs + base + this.margin;
  }

  /** How much frames are held back now, in ms. */
  get delay(): number {
    return this.margin;
  }

  private quickest(): number | null {
    let min: number | null = null;
    for (const r of this.recent) if (min === null || r.late < min) min = r.late;
    return min;
  }
}
