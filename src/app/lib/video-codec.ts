/**
 * Encoding your camera or screen, and decoding everyone else's, with the
 * window's own video codecs (WebCodecs). Hardware encoders come first: the
 * graphics card's (NVENC on NVIDIA, Quick Sync on Intel, AMF on AMD,
 * VideoToolbox on Apple, MediaCodec on Android), in the best codec the
 * other side can decode: AV1, then HEVC, VP9 and H.264, with software
 * H.264 or VP8 as the fallback. Quality adapts to the connection on its
 * own. The bytes go through `video-frame.ts`; the call itself is the
 * core's. No app imports, so the browser preview's sample calls can use it.
 */
import { FrameOrder } from "./frame-order.ts";
import { encodeVideoFrame, type VideoFrameHeader, type VideoTrackName } from "./video-frame.ts";
import { STILL_AFTER, busyness, seemsMotion } from "./screen-motion.ts";
import { Pace, Playout } from "./video-pace.ts";

/** Whether this window can encode and decode video at all. */
export const CAN_DO_VIDEO = typeof VideoEncoder !== "undefined" && typeof VideoDecoder !== "undefined";

export type CodecFamily = "av1" | "hevc" | "vp9" | "h264" | "vp8";

/** The order to try codecs in: newest and most efficient first. */
export const BEST_FIRST: CodecFamily[] = ["av1", "hevc", "vp9", "h264", "vp8"];
/** What to send someone who hasn't said what they can decode (an older app). */
export const SAFE_CODECS: CodecFamily[] = ["h264", "vp8"];
/** Codecs fast enough to encode in software in real time. */
const SOFTWARE: CodecFamily[] = ["h264", "vp8"];

/** The family of a WebCodecs codec string. */
export function familyOf(codec: string): CodecFamily | null {
  const prefix = codec.split(".")[0];
  if (prefix === "avc1" || prefix === "avc3") return "h264";
  if (prefix === "vp8") return "vp8";
  if (prefix === "vp09" || prefix === "vp9") return "vp9";
  if (prefix === "av01") return "av1";
  if (prefix === "hvc1" || prefix === "hev1") return "hevc";
  return null;
}

/**
 * The codec string for a family at a size and frame rate: the profile and
 * level that cover it (High profile H.264, Main AV1, HEVC and VP9).
 */
export function codecString(family: CodecFamily, width: number, height: number, fps: number): string {
  const rate = width * height * fps;
  const tier = rate <= 1920 * 1080 * 30 ? 0 : rate <= 1920 * 1080 * 60 ? 1 : rate <= 3840 * 2160 * 30 ? 2 : 3;
  switch (family) {
    case "av1":
      return ["av01.0.08M.08", "av01.0.09M.08", "av01.0.12M.08", "av01.0.13M.08"][tier]!;
    case "hevc":
      return ["hvc1.1.6.L120.B0", "hvc1.1.6.L123.B0", "hvc1.1.6.L150.B0", "hvc1.1.6.L153.B0"][tier]!;
    case "vp9":
      return ["vp09.00.40.08", "vp09.00.41.08", "vp09.00.50.08", "vp09.00.51.08"][tier]!;
    case "h264":
      return ["avc1.640028", "avc1.64002a", "avc1.640033", "avc1.640034"][tier]!;
    case "vp8":
      return "vp8";
  }
}

/**
 * Bits a second for a size and frame rate. Newer codecs need fewer for the
 * same picture; a screen needs more per pixel, for sharp text.
 */
export function videoBitrate(width: number, height: number, fps: number, opts: { screen?: boolean; family?: CodecFamily } = {}): number {
  const efficiency = { av1: 0.6, hevc: 0.65, vp9: 0.7, h264: 1, vp8: 1.1 }[opts.family ?? "h264"];
  const perPixel = (opts.screen ? 0.12 : 0.08) * efficiency;
  const ceiling = opts.screen ? 16_000_000 : 10_000_000;
  return Math.round(Math.min(ceiling, Math.max(200_000, width * height * fps * perPixel)));
}

/** Even sizes, which encoders need, scaled down to at most `maxHeight` lines (0: as it comes). */
export function encodeSize(width: number, height: number, maxHeight: number): { width: number; height: number } {
  const scale = maxHeight > 0 ? Math.min(1, maxHeight / Math.max(1, height)) : 1;
  const even = (n: number) => Math.max(2, Math.round((n * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

/** Heights quality steps through, best first. */
export const LADDER = [2160, 1440, 1080, 720, 540, 360, 240];

export type Capabilities = {
  /** Codecs this window can decode. */
  decodes: CodecFamily[];
  /** Codecs the graphics card (or other hardware) can encode. */
  hardware: CodecFamily[];
  /** Codecs that encode in software here. */
  software: CodecFamily[];
};

let probed: Promise<Capabilities> | null = null;

/** Whether video may use the graphics card (Settings › Voice and video). */
let hardwareOn = true;
/** The codec you chose to send in; null picks the best one. */
let chosenCodec: CodecFamily | null = null;
const liveSenders = new Set<VideoSender>();

/**
 * Turns the graphics card on or off for video. Video already going starts
 * again on the new choice: encoders at once, decoders at the next full picture.
 */
export function setHardwareAcceleration(on: boolean) {
  if (on === hardwareOn) return;
  hardwareOn = on;
  for (const s of liveSenders) s.rebuild();
}

/** Sends in this codec when the other side can play it (null: the best one). Video already going switches at once. */
export function setChosenCodec(codec: string | null) {
  const next = codec && (BEST_FIRST as string[]).includes(codec) ? (codec as CodecFamily) : null;
  if (next === chosenCodec) return;
  chosenCodec = next;
  for (const s of liveSenders) s.rebuild();
}

/** What this device can encode and decode, found once and kept. */
export function capabilities(): Promise<Capabilities> {
  probed ??= (async () => {
    const none: Capabilities = { decodes: [], hardware: [], software: [] };
    if (!CAN_DO_VIDEO) return none;
    const caps = none;
    for (const family of BEST_FIRST) {
      const codec = codecString(family, 1920, 1080, 30);
      const base = { codec, width: 1920, height: 1080, framerate: 30, bitrate: 4_000_000, latencyMode: "realtime" as const, ...annexB(family) };
      const ok = async (f: () => Promise<{ supported?: boolean }>) => {
        try {
          return !!(await f()).supported;
        } catch {
          return false;
        }
      };
      if (await ok(() => VideoDecoder.isConfigSupported({ codec }))) caps.decodes.push(family);
      if (await ok(() => VideoEncoder.isConfigSupported({ ...base, hardwareAcceleration: "prefer-hardware" }))) caps.hardware.push(family);
      if (SOFTWARE.includes(family) && (await ok(() => VideoEncoder.isConfigSupported({ ...base, hardwareAcceleration: "prefer-software" }))))
        caps.software.push(family);
    }
    return caps;
  })();
  return probed;
}

/** H.264 and HEVC as plain Annex B, so the decoder needs nothing more. */
function annexB(family: CodecFamily): Partial<VideoEncoderConfig> {
  if (family === "h264") return { avc: { format: "annexb" } };
  if (family === "hevc") return { hevc: { format: "annexb" } } as Partial<VideoEncoderConfig>;
  return {};
}

/** Above this many pixels, the window only offers the graphics card up to `WINDOW_FPS`. */
const FULL_HD = 1920 * 1088;
const WINDOW_FPS = 30;

/**
 * What to ask the window's encoder for. Graphics cards encode 1440p and 4K
 * well past 60 frames a second, but the window says they can't above 30
 * and falls back to the processor, at hundreds of megabytes of memory. So
 * it's asked for 30 and given the real rate; the encoder shares the bitrate
 * out per frame, so it's asked for that much less.
 */
export function forEncoder(c: VideoEncoderConfig): VideoEncoderConfig {
  const fps = c.framerate ?? WINDOW_FPS;
  if (c.hardwareAcceleration !== "prefer-hardware" || c.width * c.height <= FULL_HD || fps <= WINDOW_FPS) return c;
  return { ...c, framerate: WINDOW_FPS, ...(c.bitrate ? { bitrate: Math.round((c.bitrate * WINDOW_FPS) / fps) } : {}) };
}

/**
 * The encoder to use for a size: the best codec every receiver can decode,
 * on the graphics card first (unless that's turned off), then in software.
 */
export async function pickEncoder(
  width: number,
  height: number,
  fps: number,
  opts: {
    screen: boolean;
    receivers: CodecFamily[];
    motion?: boolean;
    hardware?: boolean;
    codec?: CodecFamily | null;
    /** Encoders that said they'd work here and then didn't (see `encoderKey`). */
    broken?: ReadonlySet<string>;
  },
): Promise<VideoEncoderConfig | null> {
  if (!CAN_DO_VIDEO) return null;
  const caps = await capabilities();
  const allowed = opts.receivers.length > 0 ? opts.receivers : SAFE_CODECS;
  const tries: VideoEncoderConfig[] = [];
  const hardware = opts.hardware ?? hardwareOn;
  // The codec you chose comes first, if everyone can play it.
  const chosen = opts.codec === undefined ? chosenCodec : opts.codec;
  if (chosen && allowed.includes(chosen)) {
    if (hardware && caps.hardware.includes(chosen)) tries.push(config(chosen, width, height, fps, opts.screen, "prefer-hardware", opts.motion));
    tries.push(config(chosen, width, height, fps, opts.screen, hardware ? "no-preference" : "prefer-software", opts.motion));
  }
  if (hardware) {
    for (const family of BEST_FIRST.filter((f) => allowed.includes(f) && caps.hardware.includes(f))) {
      tries.push(config(family, width, height, fps, opts.screen, "prefer-hardware", opts.motion));
    }
  }
  for (const family of SOFTWARE.filter((f) => allowed.includes(f))) {
    tries.push(config(family, width, height, fps, opts.screen, hardware ? "no-preference" : "prefer-software", opts.motion));
  }
  for (const c of tries) {
    if (opts.broken?.has(encoderKey(c))) continue;
    try {
      if ((await VideoEncoder.isConfigSupported(forEncoder(c))).supported) return c;
    } catch {
      // Not this one.
    }
  }
  return null;
}

/** One of this device's encoders: a codec, on the graphics card or not. */
export function encoderKey(c: VideoEncoderConfig): string {
  return `${familyOf(c.codec)}:${c.hardwareAcceleration}`;
}

/** Failures in a row before an encoder is left alone: one can be a driver starting again. */
const FAILS_BEFORE_NEXT = 2;

/** How long someone who just came may take to say what they can play, before they count as an older app. */
export const SAY_WITHIN_MS = 3000;

/**
 * The codecs everyone in a call or voice channel can play. Someone who
 * hasn't said is an older app, which plays `SAFE_CODECS`; someone who only
 * just came is left out until they've had time to say, so a person joining
 * doesn't drop everyone's picture to those for a moment. With nobody there
 * yet, anything goes.
 */
export function commonCodecs(people: { codecs: CodecFamily[]; hereMs: number }[]): CodecFamily[] {
  let common = BEST_FIRST;
  for (const p of people) {
    if (p.codecs.length === 0 && p.hereMs < SAY_WITHIN_MS) continue;
    const theirs = p.codecs.length > 0 ? p.codecs : SAFE_CODECS;
    common = common.filter((c) => theirs.includes(c));
  }
  return common;
}

/**
 * Why the codec you chose (or with none chosen, this device's best) isn't
 * the one going out. Null when it is, or when what goes out is better.
 */
export function whyNot(wanted: CodecFamily | null, sending: CodecFamily, receivers: CodecFamily[]): SenderInfo["instead"] | null {
  if (!wanted || wanted === sending) return null;
  return { wanted, why: (receivers.length > 0 ? receivers : SAFE_CODECS).includes(wanted) ? "device" : "others" };
}

function config(family: CodecFamily, width: number, height: number, fps: number, screen: boolean, hw: HardwareAcceleration, motion = false): VideoEncoderConfig {
  return {
    codec: codecString(family, width, height, fps),
    width,
    height,
    framerate: fps,
    bitrate: videoBitrate(width, height, fps, { screen, family }),
    bitrateMode: "variable",
    latencyMode: "realtime",
    hardwareAcceleration: hw,
    // A shared screen keeps text sharp (the encoder may drop frames for
    // it), unless it's shared for motion, like a video or a game.
    contentHint: screen && !motion ? "detail" : "motion",
    ...annexB(family),
  } as VideoEncoderConfig;
}

/** How the call's connection is doing, as the core says. */
export type Quality = "excellent" | "good" | "fair" | "poor" | null;

/** The best height a call's connection quality allows. */
export function qualityCap(q: Quality, screen: boolean): number {
  if (q === "poor") return screen ? 720 : 360;
  if (q === "fair") return screen ? 1080 : 720;
  return Infinity;
}

export type SenderInfo = {
  codec: string;
  family: CodecFamily;
  hardware: boolean;
  width: number;
  height: number;
  /** The frame rate aimed for. */
  fps: number;
  /** The bitrate aimed for, in bits a second. */
  bitrate: number;
  /** What actually went out in the last second: frames, and kilobits. */
  sentFps: number;
  sentKbps: number;
  /** Frames dropped since it started: the connection or the encoder couldn't keep up. */
  dropped: number;
  /** Dropping frames most seconds lately: the connection is too slow for this video. */
  struggling: boolean;
  /** A shared screen: tuned for motion (a game, a video) rather than sharp text, as worked out from the picture. */
  motion?: boolean;
  /** The codec you chose, or this device's best, when another goes out, and why: someone can't play it, or this device can't send it now. */
  instead?: { wanted: CodecFamily; why: "others" | "device" };
};

/** One person's track coming in, over the last second, for Call details. */
export type ReceiverInfo = {
  codec: string;
  family: CodecFamily | null;
  width: number;
  height: number;
  fps: number;
  kbps: number;
  /** Frames dropped since it started: lost, or skipped to catch up. */
  dropped: number;
};

/** What the core says about each frame sent. */
export type Sent = { keyframe: boolean; skipped: boolean };

/** How often the sender looks at how sending went. */
const ADAPT_EVERY_MS = 1000;
/** Skips in a second that mean "send less". */
const TOO_MANY_SKIPS = 2;
/** A clean stretch, in seconds, before trying more. Each recent step down doubles it (up to 8 times), so it settles instead of see-sawing. */
const CLEAN_TO_GROW = 6;
/** After this long without a step down, it tries more as readily as at the start. */
const CALM_AFTER_MS = 60_000;
/**
 * A full picture at least this often, for anyone who missed one. Otherwise
 * only when asked (someone new, or frames skipped): each one is large and
 * briefly softer at the same bitrate, so frequent ones made the picture
 * pulse and crowded the voice.
 */
const KEYFRAME_EVERY_MS = 10_000;

/**
 * One of your tracks, encoded and handed to `send` frame by frame. It
 * starts at the best your source and limits allow and adapts on its own:
 * frames skipped because a connection couldn't keep up lower the bitrate,
 * then the resolution; a clean stretch raises them again, up to the limits
 * and what the call's connection quality allows. Feed it frames with
 * `encode`; it closes each one.
 */
export class VideoSender {
  private encoder: VideoEncoder | null = null;
  private config: VideoEncoderConfig | null = null;
  private configuring: Promise<void> | null = null;
  private seq = 0;
  private lastKey = 0;
  private wantKey = true;
  /** Which frames to encode, at an even beat (video-pace.ts). */
  private pace = new Pace();
  /** When a skipped frame last lowered the bitrate straight away. */
  private quickDrop = -Infinity;
  private closed = false;
  /** The source's own size, from its frames. */
  private source = { width: 0, height: 0 };
  /** Where on the ladder (an index into LADDER, after the limit), and the bitrate there. */
  private step = 0;
  private bitrate = 0;
  private skips = 0;
  private clean = 0;
  /** Recent steps down, and when the last was. */
  private drops = 0;
  private lastDrop = 0;
  /** This second's frames and bytes sent, frames dropped in all, and the last few seconds' drops. */
  private second = { frames: 0, bytes: 0, deltaBytes: 0 };
  /** A shared screen's last seconds of busyness (screen-motion.ts), oldest first. */
  private busy: number[] = [];
  private dropped = 0;
  private droppedBefore = 0;
  private recentDrops: number[] = [];
  private adaptTimer: ReturnType<typeof setInterval>;
  private quality: Quality = null;
  private receivers: CodecFamily[] = [];
  /** Encoders that failed, and how many times in a row. */
  private fails = new Map<string, number>();
  private broken = new Set<string>();
  info: SenderInfo | null = null;

  private readonly track: VideoTrackName;
  private limits: { maxHeight: number; maxFps: number };
  private readonly send: (bytes: Uint8Array) => Promise<Sent>;
  private readonly onError?: (message: string) => void;
  /** A screen showing motion (a game, a video) rather than still things; worked out as it goes. */
  private motion = false;
  /** A game: tuned for motion from the first frame, and it stays so (no starting again when a menu sits still). */
  private readonly game: boolean;
  private readonly onMotion?: (motion: boolean) => void;

  constructor(
    track: VideoTrackName,
    limits: { maxHeight: number; maxFps: number },
    send: (bytes: Uint8Array) => Promise<Sent>,
    onError?: (message: string) => void,
    opts: { onMotion?: (motion: boolean) => void; game?: boolean } = {},
  ) {
    this.onMotion = opts.onMotion;
    this.game = !!opts.game;
    this.motion = this.game;
    this.track = track;
    this.limits = limits;
    this.send = send;
    this.onError = onError;
    this.adaptTimer = setInterval(() => this.adapt(), ADAPT_EVERY_MS);
    liveSenders.add(this);
  }

  /** Picks the encoder again, for the next frame (hardware acceleration changed). */
  rebuild() {
    this.restart();
  }

  /** Asks for the next frame to be a keyframe. */
  keyframe() {
    this.wantKey = true;
  }

  /** The codecs everyone it sends to can decode; a change picks the encoder again. */
  setReceivers(codecs: CodecFamily[]) {
    const same = codecs.length === this.receivers.length && codecs.every((c) => this.receivers.includes(c));
    if (same) return;
    this.receivers = codecs;
    this.restart();
  }

  /** How the call's connection is doing: a poor one caps the resolution. */
  setQuality(q: Quality) {
    if (q === this.quality) return;
    this.quality = q;
    if (this.height() > qualityCap(q, this.track === "screen")) this.restart();
  }

  /** New limits (from settings or the share dialog). */
  setLimits(limits: { maxHeight: number; maxFps: number }) {
    if (limits.maxHeight === this.limits.maxHeight && limits.maxFps === this.limits.maxFps) return;
    this.limits = limits;
    this.step = 0;
    this.restart();
  }

  private fps() {
    return this.limits.maxFps > 0 ? this.limits.maxFps : 30;
  }

  /** The best height allowed: the source, your limit and the connection. */
  private ceiling() {
    const limit = this.limits.maxHeight > 0 ? this.limits.maxHeight : Infinity;
    return Math.min(this.source.height || 720, limit, qualityCap(this.quality, this.track === "screen"));
  }

  /** The heights it can step through for this source and limits, best first. */
  private ladder() {
    const top = this.ceiling();
    const rungs = LADDER.filter((h) => h < top);
    return [top, ...rungs];
  }

  private height() {
    const l = this.ladder();
    return l[Math.min(this.step, l.length - 1)]!;
  }

  private restart() {
    this.encoder?.close();
    this.encoder = null;
    this.config = null;
  }

  /** Once a second: less after skips, more after a clean stretch. */
  private adapt() {
    if (!this.config || this.closed) return;
    if (this.watchMotion()) {
      // Starting again with a new encoder: nothing to adapt until it runs.
      this.skips = 0;
      return;
    }
    this.report();
    const family = familyOf(this.config.codec) ?? "h264";
    const size = { width: this.config.width, height: this.config.height };
    const full = videoBitrate(size.width, size.height, this.fps(), { screen: this.track === "screen", family });
    if (this.drops > 0 && performance.now() - this.lastDrop > CALM_AFTER_MS) this.drops = 0;
    if (this.skips >= TOO_MANY_SKIPS) {
      this.clean = 0;
      this.drops = Math.min(this.drops + 1, 3);
      this.lastDrop = performance.now();
      this.bitrate = Math.round(this.bitrate * 0.7);
      if (this.bitrate < full * 0.45 && this.step < this.ladder().length - 1) {
        // Fewer bits can't keep this size sharp: a size down.
        this.step++;
        this.restart();
      } else {
        this.retune();
      }
    } else if ((this.clean += this.skips === 0 ? 1 : 0.5) >= CLEAN_TO_GROW * 2 ** this.drops) {
      // A skip now and then only slows this down, so it never stays small for good.
      this.clean = 0;
      if (this.bitrate < full) {
        this.bitrate = Math.min(full, Math.round(this.bitrate * 1.15));
        this.retune();
      } else if (this.step > 0) {
        this.step--;
        this.restart();
      }
    }
    this.skips = 0;
  }

  /** A shared screen: smooth frames for a game or a video, sharp text for the rest. Whether that changed. */
  private watchMotion(): boolean {
    if (this.track !== "screen" || this.game) return false;
    this.busy = [...this.busy, busyness(this.second.deltaBytes, this.bitrate)].slice(-STILL_AFTER);
    const motion = seemsMotion(this.motion, this.busy);
    if (motion === this.motion) return false;
    this.motion = motion;
    this.busy = [];
    this.onMotion?.(motion);
    // The encoder is tuned for one or the other: set it up again.
    this.restart();
    return true;
  }

  private retune() {
    if (!this.encoder || !this.config) return;
    try {
      this.config = { ...this.config, bitrate: this.bitrate };
      this.encoder.configure(forEncoder(this.config));
      if (this.info) this.info = { ...this.info, bitrate: this.bitrate };
    } catch {
      this.restart();
    }
  }

  /** Encodes one frame (closing it), unless it comes too soon or the encoder is behind. */
  encode(frame: VideoFrame) {
    const now = performance.now();
    const due = 1000 / this.fps();
    this.source = { width: frame.displayWidth, height: frame.displayHeight };
    if (this.closed || !this.pace.take(now, due)) {
      frame.close();
      return;
    }
    const size = encodeSize(frame.displayWidth, frame.displayHeight, this.height());
    if (this.encoder && this.encoder.encodeQueueSize > 2) {
      // The encoder is behind: this frame is dropped.
      this.dropped++;
      frame.close();
      return;
    }
    if (!this.encoder || this.config?.width !== size.width || this.config?.height !== size.height) {
      // A new size (or the first frame): set up an encoder for it first.
      if (!this.configuring) this.configuring = this.setUp(size.width, size.height).finally(() => (this.configuring = null));
      frame.close();
      return;
    }
    const keyFrame = this.wantKey || now - this.lastKey > KEYFRAME_EVERY_MS;
    if (keyFrame) {
      this.wantKey = false;
      this.lastKey = now;
    }
    try {
      this.encoder.encode(frame, { keyFrame });
    } catch {
      this.wantKey = true;
    }
    frame.close();
  }

  private async setUp(width: number, height: number) {
    const config = await pickEncoder(width, height, this.fps(), { screen: this.track === "screen", receivers: this.receivers, motion: this.motion, broken: this.broken });
    if (this.closed) return;
    if (!config) {
      // Nothing left to try: give the ones that failed another go.
      if (this.broken.size > 0) {
        this.broken.clear();
        this.fails.clear();
        return;
      }
      this.onError?.("This device can't encode video for this call.");
      return;
    }
    // Keep a bitrate learned on a slow connection, within this size's range.
    if (this.bitrate > 0) config.bitrate = Math.min(config.bitrate ?? this.bitrate, Math.max(this.bitrate, (config.bitrate ?? 0) * 0.45));
    this.bitrate = config.bitrate ?? 1_000_000;
    this.encoder?.close();
    const encoder = new VideoEncoder({
      output: (chunk) => {
        this.fails.delete(encoderKey(config));
        void this.output(chunk, config);
      },
      error: () => {
        // Start again with the next frame, in the next best codec if this one keeps failing.
        this.failed(config);
        if (this.encoder !== encoder) return;
        this.encoder = null;
        this.wantKey = true;
      },
    });
    try {
      encoder.configure(forEncoder(config));
    } catch {
      this.failed(config);
      return;
    }
    this.encoder = encoder;
    this.config = config;
    this.wantKey = true;
    const family = familyOf(config.codec) ?? "h264";
    const best = hardwareOn ? (await capabilities()).hardware[0] : undefined;
    const instead = whyNot(chosenCodec ?? best ?? null, family, this.receivers);
    this.info = {
      codec: config.codec,
      family,
      hardware: config.hardwareAcceleration === "prefer-hardware",
      width,
      height,
      fps: this.fps(),
      bitrate: this.bitrate,
      sentFps: this.info?.sentFps ?? 0,
      sentKbps: this.info?.sentKbps ?? 0,
      dropped: this.dropped,
      struggling: this.info?.struggling ?? false,
      ...(this.track === "screen" ? { motion: this.motion } : {}),
      ...(instead ? { instead } : {}),
    };
  }

  /** An encoder said it would work and didn't: after a few times, the next best is used instead. */
  private failed(config: VideoEncoderConfig) {
    const key = encoderKey(config);
    const n = (this.fails.get(key) ?? 0) + 1;
    this.fails.set(key, n);
    if (n >= FAILS_BEFORE_NEXT) this.broken.add(key);
  }

  private async output(chunk: EncodedVideoChunk, config: VideoEncoderConfig) {
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    const bytes = encodeVideoFrame(
      {
        track: this.track,
        keyframe: chunk.type === "key",
        seq: this.seq++,
        timestampUs: chunk.timestamp,
        width: config.width,
        height: config.height,
        codec: config.codec,
      },
      data,
    );
    if (!bytes) return;
    try {
      const sent = await this.send(bytes);
      if (sent.keyframe) this.wantKey = true;
      if (sent.skipped) {
        this.skips++;
        this.dropped++;
        this.backOff();
      } else {
        this.second.frames++;
        this.second.bytes += bytes.length;
        if (chunk.type !== "key") this.second.deltaBytes += bytes.length;
      }
    } catch {
      // The call is ending.
    }
  }

  /**
   * A frame was skipped: the connection is behind now. Asks the encoder for
   * a little less at once, before the keyframe that's needed next, rather
   * than at the next look a second later; at most once a second.
   */
  private backOff() {
    const now = performance.now();
    if (now - this.quickDrop < ADAPT_EVERY_MS) return;
    this.quickDrop = now;
    this.bitrate = Math.round(this.bitrate * 0.85);
    this.retune();
  }

  /** Once a second: what went out, for Call details. */
  private report() {
    const dropped = this.dropped - this.droppedBefore;
    this.droppedBefore = this.dropped;
    this.recentDrops = [...this.recentDrops, dropped].slice(-5);
    if (this.info) {
      this.info = {
        ...this.info,
        sentFps: this.second.frames,
        sentKbps: Math.round((this.second.bytes * 8) / 1000),
        dropped: this.dropped,
        struggling: this.recentDrops.filter((d) => d > 0).length >= 3,
      };
    }
    this.second = { frames: 0, bytes: 0, deltaBytes: 0 };
  }

  close() {
    this.closed = true;
    liveSenders.delete(this);
    clearInterval(this.adaptTimer);
    try {
      this.encoder?.close();
    } catch {
      // Already closed.
    }
    this.encoder = null;
  }
}

/**
 * Feeds a camera or screen track to a sender until stopped. Uses the
 * track's own frames where the window offers them, else takes frames from
 * a hidden video element.
 */
export function pumpTrack(track: MediaStreamTrack, sender: VideoSender): () => void {
  let stopped = false;
  const Processor = (globalThis as { MediaStreamTrackProcessor?: new (o: { track: MediaStreamTrack }) => { readable: ReadableStream<VideoFrame> } })
    .MediaStreamTrackProcessor;
  if (Processor) {
    const reader = new Processor({ track }).readable.getReader();
    // Some tracks hand every frame over with the same timestamp (frames
    // from decoded JPEGs come out at 0), which leaves the encoder and the
    // viewer no times to pace by. Those get the time they arrived instead.
    let previous = -1;
    void (async () => {
      while (!stopped) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done || !value) break;
        if (stopped) {
          value.close();
          continue;
        }
        let frame = value;
        if (frame.timestamp <= previous) {
          frame = new VideoFrame(value, { timestamp: Math.max(previous + 1, Math.round(performance.now() * 1000)) });
          value.close();
        }
        previous = frame.timestamp;
        sender.encode(frame);
      }
    })();
    return () => {
      stopped = true;
      void reader.cancel().catch(() => {});
    };
  }
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = new MediaStream([track]);
  void video.play().catch(() => {});
  const take = () => {
    if (stopped) return;
    if (video.readyState >= 2 && video.videoWidth > 0) {
      try {
        sender.encode(new VideoFrame(video, { timestamp: Math.round(performance.now() * 1000) }));
      } catch {
        // Not ready yet.
      }
    }
    if ("requestVideoFrameCallback" in video) video.requestVideoFrameCallback(take);
    else setTimeout(take, 16);
  };
  take();
  return () => {
    stopped = true;
    video.srcObject = null;
  };
}

/** One frame from the call, and who sent it. */
type IncomingFrame = VideoFrameHeader & { identity: string; data: Uint8Array };

type Incoming = { decoder: VideoDecoder; codec: string; hardware: boolean };

/** More frames than this still waiting in a decoder when the next arrives means it's far behind. */
const MAX_QUEUED = 4;
/** Decoded frames waiting for their moment, at most; older ones are skipped. */
const MAX_WAITING = 3;
/** A frame due within this of the screen's next refresh is shown now. */
const DUE_SLACK_MS = 4;
/** The last picture is kept this often while it's on screen somewhere (it's copied from there when needed). */
const KEEP_LAST_MS = 500;

/** A track that drew nothing for this long has stopped: their picture shows again. */
export const STALE_AFTER_MS = 3000;

/** Draws a picture onto a canvas, sized to it. */
function paint(canvas: HTMLCanvasElement | OffscreenCanvas, picture: CanvasImageSource, w: number, h: number) {
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  // Video has no see-through parts, which lets the window draw it more cheaply.
  (canvas.getContext("2d", { alpha: false }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null)?.drawImage(picture, 0, 0);
}

/**
 * Everyone's video coming in: one decoder for each person's track (hardware
 * where the device has one), drawing onto whichever canvases show it. A
 * track that missed a frame, or couldn't decode one, asks its sender for a
 * keyframe with `askForKeyframe`; one that stops arriving counts as stopped
 * after a few seconds. Frames are shown at an even beat (`Playout` in
 * video-pace.ts): one that's decoded early waits for its moment, with the
 * screen's refresh.
 */
export class VideoHub {
  private incoming = new Map<string, Incoming>();
  /** Each track's frames, put back in order. */
  private orders = new Map<string, FrameOrder<IncomingFrame>>();
  private canvases = new Map<string, Set<HTMLCanvasElement>>();
  /** Canvases waiting for their first picture, and who to tell. */
  private waiting = new Map<HTMLCanvasElement, () => void>();
  /**
   * Each track's last picture, so a new place to show it (watching a
   * stream large, the small player) starts with it at once: a still screen
   * can go a while between frames.
   */
  private last = new Map<string, OffscreenCanvas>();
  /** When each track last drew a picture, for "is their video showing". */
  readonly lastDrawn = new Map<string, number>();
  /** The size each track arrives in, for Call details. */
  readonly sizes = new Map<string, { width: number; height: number; codec: string }>();
  /** Each track over the last second, for Call details. */
  readonly rates = new Map<string, ReceiverInfo>();
  private counts = new Map<string, { frames: number; bytes: number; dropped: number }>();
  private count(key: string) {
    let c = this.counts.get(key);
    if (!c) this.counts.set(key, (c = { frames: 0, bytes: 0, dropped: 0 }));
    return c;
  }
  private listeners = new Set<() => void>();
  private staleTimer: ReturnType<typeof setInterval> | null = null;
  /** Each track's timing, when each frame on its way should show, and decoded frames waiting for that. */
  private playouts = new Map<string, Playout>();
  private showAt = new Map<string, Map<number, number>>();
  private waitingFrames = new Map<string, { frame: VideoFrame; at: number }[]>();
  private ticking = false;
  /** When the last picture was kept, for each track. */
  private keptAt = new Map<string, number>();

  private askForKeyframe?: (identity: string, track: VideoTrackName) => void;
  constructor(askForKeyframe?: (identity: string, track: VideoTrackName) => void) {
    this.askForKeyframe = askForKeyframe;
  }

  static key(identity: string, track: VideoTrackName) {
    return `${identity}:${track}`;
  }

  /**
   * Shows a track on a canvas until the returned function is called, with
   * its last picture straight away if there is one. `drawn` is told when the
   * canvas first has a picture.
   */
  show(key: string, canvas: HTMLCanvasElement, drawn?: () => void): () => void {
    let set = this.canvases.get(key);
    if (!set) this.canvases.set(key, (set = new Set()));
    set.add(canvas);
    // Its newest picture: from where it's on screen already, else the one kept.
    const showing = [...set].find((c) => c !== canvas && c.width > 2);
    const last = showing ?? this.last.get(key);
    if (last && this.lastDrawn.has(key)) {
      paint(canvas, last, last.width, last.height);
      drawn?.();
    } else if (drawn) this.waiting.set(canvas, drawn);
    return () => {
      set!.delete(canvas);
      this.waiting.delete(canvas);
    };
  }

  /** Calls `f` when a track starts or stops drawing. */
  subscribe(f: () => void): () => void {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  }

  private changed() {
    for (const l of this.listeners) l();
  }

  /** One frame from the call. */
  push(frame: IncomingFrame) {
    if (!CAN_DO_VIDEO) return;
    this.staleTimer ??= setInterval(() => this.dropStale(), 1000);
    const key = VideoHub.key(frame.identity, frame.track);
    let order = this.orders.get(key);
    if (!order) this.orders.set(key, (order = new FrameOrder()));
    this.sizes.set(key, { width: frame.width, height: frame.height, codec: frame.codec });
    const counted = this.count(key);
    counted.bytes += frame.data.length;
    const droppedBefore = order.dropped;
    const now = performance.now();
    // When this frame should show, from how unevenly frames have been coming.
    let playout = this.playouts.get(key);
    if (!playout) this.playouts.set(key, (playout = new Playout()));
    let due = this.showAt.get(key);
    if (!due) this.showAt.set(key, (due = new Map()));
    due.set(frame.timestampUs, playout.arrived(frame.timestampUs / 1000, now));
    if (due.size > 240) due.delete(due.keys().next().value!);
    const ready = order.push(frame, now);
    // Far behind: drop to the next keyframe rather than show old frames.
    // Looked at before these go in, as several can come at once.
    const behind = (this.incoming.get(key)?.decoder.decodeQueueSize ?? 0) > MAX_QUEUED;
    for (const [i, f] of ready.entries()) {
      if ((!behind || f.keyframe) && this.decode(key, f)) continue;
      // The rest build on this one.
      order.broke();
      counted.dropped += ready.length - i;
      break;
    }
    counted.dropped += order.dropped - droppedBefore;
    if (order.shouldAsk(now)) this.askForKeyframe?.(frame.identity, frame.track);
  }

  /** Decodes a track's next frame. False if it can't: the track then needs a keyframe. */
  private decode(key: string, frame: IncomingFrame): boolean {
    let inc = this.incoming.get(key);
    // A change to hardware acceleration waits for the next full picture, so the video doesn't stop until one comes.
    if (!inc || inc.codec !== frame.codec || (inc.hardware !== hardwareOn && frame.keyframe) || inc.decoder.state === "closed") {
      if (inc && inc.decoder.state !== "closed") inc.decoder.close();
      const decoder = new VideoDecoder({
        output: (picture) => this.decoded(key, picture),
        error: () => {
          if (this.incoming.get(key)?.decoder === decoder) this.orders.get(key)?.broke();
        },
      });
      try {
        decoder.configure({ codec: frame.codec, optimizeForLatency: true, hardwareAcceleration: hardwareOn ? "no-preference" : "prefer-software" });
      } catch {
        return false;
      }
      inc = { decoder, codec: frame.codec, hardware: hardwareOn };
      this.incoming.set(key, inc);
      // A new decoder starts with a keyframe.
      if (!frame.keyframe) return false;
    }
    try {
      if (inc.decoder.state === "unconfigured") inc.decoder.configure({ codec: frame.codec, optimizeForLatency: true, hardwareAcceleration: inc.hardware ? "no-preference" : "prefer-software" });
      inc.decoder.decode(new EncodedVideoChunk({ type: frame.keyframe ? "key" : "delta", timestamp: frame.timestampUs, data: frame.data }));
      return true;
    } catch {
      return false;
    }
  }

  /** A frame decoded: shown now if its moment has come, else when it does. */
  private decoded(key: string, picture: VideoFrame) {
    const due = this.showAt.get(key);
    const at = due?.get(picture.timestamp);
    due?.delete(picture.timestamp);
    const now = performance.now();
    // A hidden window gets no screen refreshes to wait for: shown as it comes.
    const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
    if (at === undefined || at <= now + DUE_SLACK_MS || hidden || typeof requestAnimationFrame === "undefined") {
      this.dropWaiting(key);
      return this.draw(key, picture);
    }
    let queue = this.waitingFrames.get(key);
    if (!queue) this.waitingFrames.set(key, (queue = []));
    queue.push({ frame: picture, at });
    while (queue.length > MAX_WAITING) {
      queue.shift()!.frame.close();
      this.count(key).dropped++;
    }
    if (!this.ticking) {
      this.ticking = true;
      requestAnimationFrame(() => this.tick());
    }
  }

  /** On each screen refresh while frames wait: shows the newest whose moment has come. */
  private tick() {
    const now = performance.now();
    let more = false;
    for (const [key, queue] of this.waitingFrames) {
      let i = -1;
      for (let j = 0; j < queue.length; j++) if (queue[j]!.at <= now + DUE_SLACK_MS) i = j;
      if (i >= 0) {
        const shown = queue.splice(0, i + 1);
        for (const skipped of shown.slice(0, -1)) skipped.frame.close();
        this.draw(key, shown.at(-1)!.frame);
      }
      if (queue.length > 0) more = true;
    }
    this.ticking = more;
    if (more) requestAnimationFrame(() => this.tick());
  }

  /** Frames still waiting for a track: a newer one is shown now instead. */
  private dropWaiting(key: string) {
    const queue = this.waitingFrames.get(key);
    if (!queue?.length) return;
    for (const w of queue) w.frame.close();
    this.count(key).dropped += queue.length;
    queue.length = 0;
  }

  private draw(key: string, picture: VideoFrame) {
    const [w, h] = [picture.displayWidth, picture.displayHeight];
    for (const canvas of this.canvases.get(key) ?? []) {
      paint(canvas, picture, w, h);
      const drawn = this.waiting.get(canvas);
      if (drawn) {
        this.waiting.delete(canvas);
        drawn();
      }
    }
    // Kept for a new place to start with. While it's on screen, that's
    // where it comes from (see `show`), so it's only kept now and then.
    const now = performance.now();
    const onScreen = (this.canvases.get(key)?.size ?? 0) > 0;
    if (typeof OffscreenCanvas !== "undefined" && (!onScreen || now - (this.keptAt.get(key) ?? -Infinity) >= KEEP_LAST_MS)) {
      let last = this.last.get(key);
      if (!last) this.last.set(key, (last = new OffscreenCanvas(w, h)));
      paint(last, picture, w, h);
      this.keptAt.set(key, now);
    }
    picture.close();
    this.count(key).frames++;
    const first = !this.lastDrawn.has(key);
    this.lastDrawn.set(key, performance.now());
    if (first) this.changed();
  }

  /** Tracks that stopped arriving (lost, not turned off) show the person's picture again. */
  private dropStale() {
    // Once a second: each track's numbers, for Call details.
    for (const [key, c] of this.counts) {
      const size = this.sizes.get(key);
      if (!size) continue;
      const before = this.rates.get(key);
      this.rates.set(key, {
        codec: size.codec,
        family: familyOf(size.codec),
        width: size.width,
        height: size.height,
        fps: c.frames,
        kbps: Math.round((c.bytes * 8) / 1000),
        dropped: (before?.dropped ?? 0) + c.dropped,
      });
      c.frames = 0;
      c.bytes = 0;
      c.dropped = 0;
    }
    const now = performance.now();
    let any = false;
    for (const [key, at] of this.lastDrawn) {
      if (now - at > STALE_AFTER_MS) {
        this.lastDrawn.delete(key);
        any = true;
      }
    }
    if (any) this.changed();
  }

  /** Forgets a track that stopped, so it starts afresh. */
  forget(key: string) {
    const inc = this.incoming.get(key);
    if (inc && inc.decoder.state !== "closed") inc.decoder.close();
    this.incoming.delete(key);
    this.orders.delete(key);
    this.dropWaiting(key);
    this.waitingFrames.delete(key);
    this.playouts.delete(key);
    this.showAt.delete(key);
    this.keptAt.delete(key);
    this.sizes.delete(key);
    this.rates.delete(key);
    this.counts.delete(key);
    this.last.delete(key);
    if (this.lastDrawn.delete(key)) this.changed();
  }

  /** The call ended: everything goes. */
  reset() {
    for (const key of [...this.incoming.keys()]) this.forget(key);
    this.lastDrawn.clear();
    if (this.staleTimer) clearInterval(this.staleTimer);
    this.staleTimer = null;
    this.changed();
  }
}
