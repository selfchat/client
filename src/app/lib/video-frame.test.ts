/**
 * Video frames' bytes match selfchat-proto's. Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { decodeVideoMessage, encodeVideoFrame, videoBitrate, withSender, type VideoFrameHeader } from "./video-frame.ts";

const header: VideoFrameHeader = {
  track: "screen",
  keyframe: true,
  seq: 7,
  timestampUs: 0x0102_0304_0506,
  width: 1920,
  height: 1080,
  codec: "avc1.42e01f",
};

test("a frame's header is laid out as the protocol says", () => {
  const bytes = encodeVideoFrame(header, new Uint8Array([1, 2, 3]))!;
  assert.deepEqual([...bytes.subarray(0, 3)], [4, 1, 1]);
  assert.deepEqual([...bytes.subarray(3, 7)], [0, 0, 0, 7]);
  assert.deepEqual([...bytes.subarray(7, 15)], [0, 0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual([...bytes.subarray(15, 19)], [7, 128, 4, 56]);
  assert.equal(bytes[19], 11);
  assert.equal(new TextDecoder().decode(bytes.subarray(20, 31)), "avc1.42e01f");
  assert.deepEqual([...bytes.subarray(31)], [1, 2, 3]);
});

test("a frame from the call reads back with who sent it", () => {
  const frame = encodeVideoFrame({ ...header, track: "camera", keyframe: false, codec: "vp8" }, new Uint8Array([9, 9]))!;
  const got = decodeVideoMessage(withSender("alice-id", frame))!;
  assert.equal(got.identity, "alice-id");
  assert.deepEqual(
    { ...got, data: [...got.data] },
    { identity: "alice-id", ...header, track: "camera", keyframe: false, codec: "vp8", data: [9, 9] },
  );
});

test("frames that can't be sent or read are refused", () => {
  assert.equal(encodeVideoFrame(header, new Uint8Array()), null, "empty");
  assert.equal(encodeVideoFrame({ ...header, codec: "avc1 42" }, new Uint8Array([1])), null, "odd codec");
  assert.equal(encodeVideoFrame({ ...header, codec: "" }, new Uint8Array([1])), null, "no codec");
  const ok = withSender("a", encodeVideoFrame(header, new Uint8Array([1]))!);
  assert.equal(decodeVideoMessage(ok.subarray(0, 15)), null, "cut short");
  const other = ok.slice();
  other[2] = 2;
  assert.equal(decodeVideoMessage(other), null, "another kind");
  const track = ok.slice();
  track[3] = 9;
  assert.equal(decodeVideoMessage(track), null, "unknown track");
});

test("more pixels and frames get more bits, within bounds", () => {
  assert.equal(videoBitrate(640, 360, 15), 345_600);
  assert.ok(videoBitrate(1280, 720, 30) > videoBitrate(640, 360, 30));
  assert.equal(videoBitrate(160, 90, 5), 250_000, "a floor");
  assert.equal(videoBitrate(3840, 2160, 60), 4_000_000, "a ceiling");
});
