/**
 * Keeping video frames in order, and when to ask for a keyframe. Run with
 * `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { ASK_EVERY_MS, FrameOrder, PATIENCE_MS } from "./frame-order.ts";

const key = (seq: number) => ({ seq, keyframe: true });
const delta = (seq: number) => ({ seq, keyframe: false });
const seqs = (frames: { seq: number }[]) => frames.map((f) => f.seq);

test("frames that overtake each other come out in order, without asking", () => {
  const o = new FrameOrder();
  // The first keyframe is large, so the next frame arrives before it.
  assert.deepEqual(seqs(o.push(delta(1), 0)), []);
  assert.deepEqual(seqs(o.push(key(0), 20)), [0, 1]);
  assert.deepEqual(seqs(o.push(delta(3), 40)), []);
  assert.equal(o.shouldAsk(40), false);
  assert.deepEqual(seqs(o.push(delta(2), 60)), [2, 3]);
  assert.equal(o.shouldAsk(60 + PATIENCE_MS * 10), false, "nothing is missing");
  assert.equal(o.dropped, 0);
});

test("a lost frame is asked about within a second, and the keyframe carries on", () => {
  const o = new FrameOrder();
  o.push(key(0), 0);
  // Frame 1 never comes; the rest do, 30 a second.
  let asked: number | null = null;
  let seq = 2;
  for (; asked === null; seq++) {
    const now = seq * 33;
    assert.deepEqual(o.push(delta(seq), now), [], "nothing that needs it is decoded");
    if (o.shouldAsk(now)) asked = now;
  }
  assert.ok(asked < 1000, `asked after ${asked} ms`);
  assert.deepEqual(seqs(o.push(key(seq), asked + 50)), [seq]);
  assert.deepEqual(seqs(o.push(delta(seq + 1), asked + 83)), [seq + 1]);
  assert.equal(o.shouldAsk(asked + ASK_EVERY_MS * 5), false);
});

test("a frame that can't be decoded asks at once, then once a second", () => {
  const o = new FrameOrder();
  o.push(key(0), 0);
  o.broke();
  assert.equal(o.shouldAsk(10), true);
  let asks = 0;
  for (let now = 20; now <= 3010; now += 33) {
    assert.deepEqual(o.push(delta(now), now), []);
    if (o.shouldAsk(now)) asks++;
  }
  assert.equal(asks, 2, "not with every frame");
  assert.deepEqual(seqs(o.push(key(5000), 3100)), [5000]);
  assert.equal(o.shouldAsk(9000), false);
});

test("a sender that starts again counts from 0", () => {
  const o = new FrameOrder();
  o.push(key(500), 0);
  assert.deepEqual(seqs(o.push(delta(501), 10)), [501]);
  assert.deepEqual(seqs(o.push(key(0), 20)), [0]);
  assert.deepEqual(seqs(o.push(delta(1), 30)), [1]);
});

test("a late frame is dropped, and waiting frames don't pile up", () => {
  const o = new FrameOrder();
  o.push(key(10), 0);
  assert.deepEqual(o.push(delta(9), 1), []);
  assert.equal(o.dropped, 1);
  for (let seq = 12; seq < 212; seq++) o.push(delta(seq), seq);
  assert.ok(o.dropped >= 130);
  assert.deepEqual(o.push(delta(11), 300), [], "too late to help");
  assert.deepEqual(seqs(o.push(key(212), 310)), [212]);
});
