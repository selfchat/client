/**
 * Puts one video track's frames back in order, and notices when the
 * picture can't go on without a new keyframe. Each frame comes on a stream
 * of its own, so a small one can overtake a large one before it, and all
 * but keyframes build on the frame before.
 */

/** How long a missing frame may still turn up before a keyframe is asked for. */
export const PATIENCE_MS = 400;
/** How often to ask again while there's still no keyframe (the request, or the answer, can get lost). */
export const ASK_EVERY_MS = 1000;
/** Frames kept while one before them is missing: about a second's worth. */
const MAX_HELD = 60;

export class FrameOrder<T extends { seq: number; keyframe: boolean }> {
  /** The frame that comes next, or null when only a keyframe will do. */
  private next: number | null = null;
  /** Frames that came before their turn. */
  private held = new Map<number, T>();
  /** Since when frames have been waiting for one that's missing. */
  private since: number | null = null;
  /** The decoder failed or fell behind: waiting longer won't help. */
  private broken = false;
  private askedAt = -Infinity;
  /** Frames given up on so far. */
  dropped = 0;

  /** Takes a frame, and returns those that can be decoded now, in order. */
  push(frame: T, now: number): T[] {
    const ready: T[] = [];
    if (frame.keyframe) {
      // Decodes on its own, so anything missing before it no longer
      // matters. Its number may be lower: the sender started again.
      this.next = frame.seq + 1;
      this.broken = false;
      ready.push(frame);
      for (const seq of this.held.keys()) {
        if (seq < this.next || seq > this.next + MAX_HELD) this.drop(seq);
      }
    } else if (this.next !== null && frame.seq < this.next) {
      this.dropped++;
      return ready;
    } else {
      this.held.set(frame.seq, frame);
    }
    for (let f = this.take(); f; f = this.take()) ready.push(f);
    while (this.held.size > MAX_HELD) {
      // The missing frame isn't coming, and what follows needs it.
      this.drop(Math.min(...this.held.keys()));
      this.next = null;
    }
    if (this.held.size === 0) this.since = null;
    else if (ready.length > 0) this.since = now;
    else this.since ??= now;
    return ready;
  }

  /** A frame couldn't be decoded: the ones after it can't be either, until a keyframe. */
  broke() {
    this.next = null;
    this.broken = true;
    this.dropped += this.held.size;
    this.held.clear();
    this.since = null;
  }

  /** Whether to ask the sender for a keyframe now. Says yes about once a second while one is needed. */
  shouldAsk(now: number): boolean {
    const stuck = this.broken || (this.since !== null && now - this.since >= PATIENCE_MS);
    if (!stuck || now - this.askedAt < ASK_EVERY_MS) return false;
    this.askedAt = now;
    return true;
  }

  private take(): T | undefined {
    if (this.next === null) return undefined;
    const frame = this.held.get(this.next);
    if (frame) this.held.delete(this.next++);
    return frame;
  }

  private drop(seq: number) {
    if (this.held.delete(seq)) this.dropped++;
  }
}
