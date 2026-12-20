/**
 * Choosing codecs, sizes and bitrates for video. Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { BEST_FIRST, commonCodecs, forEncoder, codecString, encodeSize, familyOf, qualityCap, SAFE_CODECS, VideoSender, videoBitrate, whyNot } from "./video-codec.ts";

test("codec strings name their family, at a level that covers the size", () => {
  assert.equal(codecString("h264", 1280, 720, 30), "avc1.640028");
  assert.equal(codecString("h264", 1920, 1080, 60), "avc1.64002a");
  assert.equal(codecString("av1", 3840, 2160, 30), "av01.0.12M.08");
  assert.equal(codecString("hevc", 3840, 2160, 60), "hvc1.1.6.L153.B0");
  assert.equal(codecString("vp9", 1920, 1080, 30), "vp09.00.40.08");
  assert.equal(codecString("vp8", 3840, 2160, 60), "vp8");
  for (const f of ["av1", "hevc", "vp9", "h264", "vp8"] as const) assert.equal(familyOf(codecString(f, 1280, 720, 30)), f);
  assert.equal(familyOf("mp4a.40.2"), null);
});

test("sizes are even and scaled to the limit, keeping the shape", () => {
  assert.deepEqual(encodeSize(1920, 1080, 720), { width: 1280, height: 720 });
  assert.deepEqual(encodeSize(1281, 721, 0), { width: 1282, height: 722 }, "as it comes, made even");
  assert.deepEqual(encodeSize(2560, 1600, 1080), { width: 1728, height: 1080 }, "a 16:10 screen stays 16:10");
  assert.deepEqual(encodeSize(640, 360, 1080), { width: 640, height: 360 }, "never scaled up");
});

test("newer codecs and smaller pictures need fewer bits; screens need more", () => {
  const h264 = videoBitrate(1920, 1080, 30, { family: "h264" });
  assert.ok(videoBitrate(1920, 1080, 30, { family: "av1" }) < h264);
  assert.ok(videoBitrate(1280, 720, 30, { family: "h264" }) < h264);
  assert.ok(videoBitrate(1920, 1080, 30, { family: "h264", screen: true }) > h264);
  assert.equal(videoBitrate(160, 90, 5), 200_000, "a floor");
  assert.equal(videoBitrate(7680, 4320, 60), 10_000_000, "a ceiling");
});

test("a weak connection caps the picture, a screen less than a camera", () => {
  assert.equal(qualityCap("poor", false), 360);
  assert.equal(qualityCap("poor", true), 720);
  assert.equal(qualityCap("fair", false), 720);
  assert.equal(qualityCap("good", false), Infinity);
  assert.equal(qualityCap(null, true), Infinity);
});

test("above full HD at 60 fps, the graphics card is asked for 30 at the same bits a frame", () => {
  const c = { codec: "avc1.640033", width: 2560, height: 1440, framerate: 60, bitrate: 12_000_000, hardwareAcceleration: "prefer-hardware" } as const;
  const asked = forEncoder(c);
  assert.equal(asked.framerate, 30);
  assert.equal(asked.bitrate, 6_000_000);
  // What already works is left alone.
  assert.equal(forEncoder({ ...c, framerate: 30 }).bitrate, 12_000_000);
  assert.equal(forEncoder({ ...c, width: 1920, height: 1080 }).framerate, 60);
  assert.equal(forEncoder({ ...c, hardwareAcceleration: "prefer-software" }).framerate, 60);
});

test("video goes out in codecs everyone there can play, whoever comes and goes", () => {
  const person = (codecs: (typeof BEST_FIRST)[number][], hereMs = 60_000) => ({ codecs, hereMs });
  const all = person(BEST_FIRST);
  const noAv1 = person(["hevc", "h264"]);
  assert.deepEqual(commonCodecs([]), BEST_FIRST, "nobody yet");
  assert.deepEqual(commonCodecs([all, all]), BEST_FIRST);
  assert.deepEqual(commonCodecs([all, noAv1]), ["hevc", "h264"]);
  assert.deepEqual(commonCodecs([all, person([])]), SAFE_CODECS, "an older app never says");
  assert.deepEqual(commonCodecs([all, person([], 500)]), BEST_FIRST, "someone who just came gets a moment to say");
  assert.deepEqual(commonCodecs([person([], 500)]), BEST_FIRST);
});

test("says why another codec goes out", () => {
  assert.equal(whyNot("av1", "av1", BEST_FIRST), null);
  assert.equal(whyNot(null, "h264", BEST_FIRST), null);
  assert.deepEqual(whyNot("av1", "h264", ["h264", "vp8"]), { wanted: "av1", why: "others" });
  assert.deepEqual(whyNot("av1", "h264", BEST_FIRST), { wanted: "av1", why: "device" });
});

/** A sender sharing a 1440p screen, with its encoder already running. */
function sharing() {
  const sender = new VideoSender("screen", { maxHeight: 0, maxFps: 30 }, async () => ({ keyframe: false, skipped: false }));
  const inside = sender as unknown as {
    adapt(): void; height(): number; skips: number; step: number; lastDrop: number; motion: boolean; bitrate: number; busy: number[];
    second: { frames: number; bytes: number; deltaBytes: number };
    source: { width: number; height: number }; config: VideoEncoderConfig | null;
    encoder: { close(): void; configure(): void } | null;
  };
  inside.source = { width: 2560, height: 1440 };
  /** One second that skipped this many frames, with the encoder set up again if it stopped. */
  const second = (skips: number) => {
    const size = encodeSize(2560, 1440, inside.height());
    const full = videoBitrate(size.width, size.height, 30, { screen: true, family: "h264" });
    if (!inside.config) {
      inside.bitrate = Math.min(full, Math.max(inside.bitrate || full, full * 0.45));
      inside.config = { codec: codecString("h264", size.width, size.height, 30), ...size };
      inside.encoder = { close() {}, configure() {} };
    }
    inside.skips = skips;
    inside.adapt();
    // A second goes by.
    inside.lastDrop -= 1000;
  };
  return { sender, inside, second };
}

test("a share that stepped down comes back up, even with a frame skipped now and then", () => {
  const { sender, inside, second } = sharing();
  try {
    for (let i = 0; i < 12; i++) second(3);
    assert.ok(inside.height() < 1440, "it stepped down");
    for (let i = 0; i < 900; i++) second(1);
    assert.equal(inside.height(), 1440);
  } finally {
    sender.close();
  }
});

test("starting to play a video doesn't break a share", () => {
  const { sender, inside, second } = sharing();
  try {
    for (let i = 0; i < 20 && !inside.motion; i++) {
      inside.second = { frames: 30, bytes: 0, deltaBytes: 10_000_000 };
      second(1);
    }
    assert.equal(inside.motion, true);
    assert.equal(inside.skips, 0);
    second(0);
  } finally {
    sender.close();
  }
});
