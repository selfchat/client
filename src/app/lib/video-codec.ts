/**
 * Encoding your camera or screen, and decoding everyone else's, with the
 * window's own video codecs (WebCodecs): hardware where the device has it.
 * The bytes go through `video-frame.ts`; the call itself is the core's.
 * No app imports, so the browser preview's sample calls can use it too.
 */
import { encodeVideoFrame, videoBitrate, type VideoTrackName } from "./video-frame";

/** Whether this window can encode and decode video at all. */
export const CAN_DO_VIDEO = typeof VideoEncoder !== "undefined" && typeof VideoDecoder !== "undefined";

/** A keyframe at least this often, so someone who missed one isn't left waiting long. */
const KEYFRAME_EVERY_MS = 2000;
/** Frames waiting in the encoder before new ones are skipped. */
const ENCODE_QUEUE = 2;

/** H.264 at a level that fits the size (3.1 up to 720p, 4.0 above). */
const h264 = (height: number) => (height > 720 ? "avc1.42e028" : "avc1.42e01f");

/**
 * The codec to encode with: H.264 first, which most devices encode in
 * hardware and every system decodes, then VP8. Hardware first for each.
 */
export async function pickEncoder(width: number, height: number, fps: number, screen: boolean): Promise<VideoEncoderConfig | null> {
  if (!CAN_DO_VIDEO) return null;
  const base = { width, height, framerate: fps, bitrate: videoBitrate(width, height, fps, screen), latencyMode: "realtime" as const };
  const tries: VideoEncoderConfig[] = [];
  for (const hardwareAcceleration of ["prefer-hardware", "no-preference"] as const) {
    tries.push({ ...base, codec: h264(height), avc: { format: "annexb" }, hardwareAcceleration });
    tries.push({ ...base, codec: "vp8", hardwareAcceleration });
  }
  for (const config of tries) {
    try {
      if ((await VideoEncoder.isConfigSupported(config)).supported) return config;
    } catch {
      // Not this one.
    }
  }
  return null;
}

/** Even sizes, which encoders need, scaled down to at most `maxHeight` lines. */
export function encodeSize(width: number, height: number, maxHeight: number): { width: number; height: number } {
  const scale = Math.min(1, maxHeight / Math.max(1, height));
  const even = (n: number) => Math.max(2, Math.round((n * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

export type SenderInfo = { codec: string; hardware: boolean; width: number; height: number };

/**
 * One of your tracks, encoded and handed to `send` frame by frame. `send`
 * says whether the next frame should be a keyframe (someone new joined, or
 * frames were skipped on a slow connection). Feed it frames with `encode`;
 * it closes each one.
 */
export class VideoSender {
  private encoder: VideoEncoder | null = null;
  private config: VideoEncoderConfig | null = null;
  private configuring: Promise<void> | null = null;
  private seq = 0;
  private lastKey = 0;
  private wantKey = true;
  private lastFrameAt = -Infinity;
  private closed = false;
  info: SenderInfo | null = null;

  constructor(
    private readonly track: VideoTrackName,
    private readonly limits: { maxHeight: number; maxFps: number },
    private readonly send: (bytes: Uint8Array) => Promise<boolean>,
    private readonly onError?: (message: string) => void,
  ) {}

  /** Asks for the next frame to be a keyframe. */
  keyframe() {
    this.wantKey = true;
  }

  /** Encodes one frame (closing it), unless it comes too soon or the encoder is behind. */
  encode(frame: VideoFrame) {
    const now = performance.now();
    const due = 1000 / this.limits.maxFps;
    if (this.closed || now - this.lastFrameAt < due * 0.9 || (this.encoder && this.encoder.encodeQueueSize > ENCODE_QUEUE)) {
      frame.close();
      return;
    }
    const size = encodeSize(frame.displayWidth, frame.displayHeight, this.limits.maxHeight);
    if (!this.encoder || this.config?.width !== size.width || this.config?.height !== size.height) {
      // A new size (or the first frame): set up an encoder for it first.
      if (!this.configuring) this.configuring = this.setUp(size.width, size.height).finally(() => (this.configuring = null));
      frame.close();
      return;
    }
    this.lastFrameAt = now;
    const keyFrame = this.wantKey || now - this.lastKey > KEYFRAME_EVERY_MS;
    if (keyFrame) {
      this.wantKey = false;
      this.lastKey = now;
    }
    try {
      // The encoder scales the frame to its own size.
      this.encoder.encode(frame, { keyFrame });
    } catch {
      this.wantKey = true;
    }
    frame.close();
  }

  private async setUp(width: number, height: number) {
    const config = await pickEncoder(width, height, this.limits.maxFps, this.track === "screen");
    if (this.closed) return;
    if (!config) {
      this.onError?.("This device can't encode video.");
      return;
    }
    this.encoder?.close();
    const encoder = new VideoEncoder({
      output: (chunk) => void this.output(chunk, config),
      error: () => {
        // Start again with the next frame.
        this.encoder = null;
        this.wantKey = true;
      },
    });
    encoder.configure(config);
    this.encoder = encoder;
    this.config = config;
    this.wantKey = true;
    this.info = { codec: config.codec, hardware: config.hardwareAcceleration === "prefer-hardware", width, height };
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
      if (await this.send(bytes)) this.wantKey = true;
    } catch {
      // The call is ending.
    }
  }

  close() {
    this.closed = true;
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
    void (async () => {
      while (!stopped) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done || !value) break;
        if (stopped) value.close();
        else sender.encode(value);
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
    else setTimeout(take, 33);
  };
  take();
  return () => {
    stopped = true;
    video.srcObject = null;
  };
}

type Incoming = { decoder: VideoDecoder; codec: string; waitingForKey: boolean };

/**
 * Everyone's video coming in: one decoder for each person's track, drawing
 * onto whichever canvases show it. A track that missed a frame waits for
 * the next keyframe.
 */
export class VideoHub {
  private incoming = new Map<string, Incoming>();
  private canvases = new Map<string, Set<HTMLCanvasElement>>();
  /** When each track last drew a picture, for "is their video showing". */
  readonly lastDrawn = new Map<string, number>();
  private listeners = new Set<() => void>();

  static key(identity: string, track: VideoTrackName) {
    return `${identity}:${track}`;
  }

  /** Shows a track on a canvas until the returned function is called. */
  show(key: string, canvas: HTMLCanvasElement): () => void {
    let set = this.canvases.get(key);
    if (!set) this.canvases.set(key, (set = new Set()));
    set.add(canvas);
    return () => set!.delete(canvas);
  }

  /** Calls `f` when a track starts or stops drawing. */
  subscribe(f: () => void): () => void {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  }

  /** One frame from the call. */
  push(frame: { identity: string; track: VideoTrackName; keyframe: boolean; timestampUs: number; codec: string; data: Uint8Array }) {
    if (!CAN_DO_VIDEO) return;
    const key = VideoHub.key(frame.identity, frame.track);
    let inc = this.incoming.get(key);
    if (!inc || inc.codec !== frame.codec || inc.decoder.state === "closed") {
      if (inc && inc.decoder.state !== "closed") inc.decoder.close();
      const decoder = new VideoDecoder({
        output: (picture) => this.draw(key, picture),
        error: () => {
          const now = this.incoming.get(key);
          if (now) now.waitingForKey = true;
        },
      });
      try {
        decoder.configure({ codec: frame.codec, optimizeForLatency: true });
      } catch {
        return;
      }
      inc = { decoder, codec: frame.codec, waitingForKey: true };
      this.incoming.set(key, inc);
    }
    if (inc.waitingForKey && !frame.keyframe) return;
    try {
      if (inc.decoder.state === "unconfigured") inc.decoder.configure({ codec: frame.codec, optimizeForLatency: true });
      inc.decoder.decode(new EncodedVideoChunk({ type: frame.keyframe ? "key" : "delta", timestamp: frame.timestampUs, data: frame.data }));
      inc.waitingForKey = false;
    } catch {
      inc.waitingForKey = true;
    }
  }

  private draw(key: string, picture: VideoFrame) {
    for (const canvas of this.canvases.get(key) ?? []) {
      if (canvas.width !== picture.displayWidth || canvas.height !== picture.displayHeight) {
        canvas.width = picture.displayWidth;
        canvas.height = picture.displayHeight;
      }
      canvas.getContext("2d")?.drawImage(picture, 0, 0);
    }
    picture.close();
    const first = !this.lastDrawn.has(key);
    this.lastDrawn.set(key, performance.now());
    if (first) for (const l of this.listeners) l();
  }

  /** Forgets a track that stopped, so it starts afresh. */
  forget(key: string) {
    const inc = this.incoming.get(key);
    if (inc && inc.decoder.state !== "closed") inc.decoder.close();
    this.incoming.delete(key);
    if (this.lastDrawn.delete(key)) for (const l of this.listeners) l();
  }

  /** The call ended: everything goes. */
  reset() {
    for (const key of [...this.incoming.keys()]) this.forget(key);
    this.lastDrawn.clear();
  }
}
