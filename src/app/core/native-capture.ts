/**
 * Sharing a screen or window chosen in selfchat's own picker, in the
 * desktop app: the app captures it natively (src-tauri/src/capture.rs) and
 * hands the frames over; they become a video track, which is what the call
 * shares, like any shared screen. Frames come in shared memory, already
 * the size they're sent at and in the encoder's own format, where the web
 * view and the graphics card allow (src-tauri/src/capture_gpu.rs);
 * otherwise as JPEGs on a channel.
 */
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import type { CaptureSource } from "./api";
import type { DetectedGame } from "../lib/game-activity";

const sessions = new WeakMap<MediaStream, number>();

export async function shareGameAudio(stream: MediaStream, channel: string) {
  // The browser preview shares nothing for real.
  if (!isTauri()) return;
  const session = sessions.get(stream);
  if (!session) throw new Error("Choose a game window to share its sound.");
  await invoke("share_game_audio", { session, channel });
}

/** The games running on this computer, the one used last first, with those of `added` that are running. */
export function detectGames(added: { name: string; path: string }[]): Promise<DetectedGame[]> {
  // The browser preview has a sample one.
  if (!isTauri()) return Promise.resolve([{ name: "Chess", path: "C:/Chess.exe", window: "window:1", icon: null }]);
  return invoke<DetectedGame[]>("detect_games", { added });
}

/** Programs with a window open that aren't known as games, to add one of them. */
export function openPrograms(): Promise<DetectedGame[]> {
  if (!isTauri()) {
    return Promise.resolve(["Card Night", "Space Trader", "Text editor"].map((name) => ({ name, path: `C:/${name}.exe`, window: null, icon: null })));
  }
  return invoke<DetectedGame[]>("open_programs");
}

/** The most frames a second a capture sends (capture.rs › MAX_FPS). */
export const MAX_FPS = 120;

/** Windows only sends a frame when something changes; a still screen is drawn again this often so it keeps going. */
const REDRAW_MS = 1000;

/** What can be shared, or null where the app can't list it (the system's picker asks instead). */
export async function nativeSources(): Promise<CaptureSource[] | null> {
  try {
    return await invoke<CaptureSource[] | null>("capture_sources");
  } catch {
    return null;
  }
}

/** Where a capture's pictures go: the track the call shares. */
interface Output {
  track: MediaStreamTrack;
  /** Shows the next picture: a JPEG, or a frame from shared memory (which it closes). */
  draw: (picture: ArrayBuffer | VideoFrame) => Promise<void>;
  /** Sends the last picture again. */
  again: () => void;
  close: () => void;
}

/** What comes with a frame in shared memory (capture.rs › Reader). */
type SharedFrame = { capture: number; width: number; height: number; timestamp: number };
type SharedBufferEvent = Event & { getBuffer: () => ArrayBuffer; additionalData: SharedFrame };
type WebView = {
  addEventListener: (type: "sharedbufferreceived", f: (e: SharedBufferEvent) => void) => void;
  releaseBuffer?: (buffer: ArrayBuffer) => void;
};
/** Bytes before the picture in a shared buffer; the first says whether it's still to be read. */
const HEADER = 64;

/** Each capture taking frames in shared memory, by its number. */
const takers = new Map<number, (frame: VideoFrame) => void>();
let listening = false;

/**
 * Starts taking frames in shared memory, once. False where the web view
 * can't share memory, or this window can't make video frames from it.
 */
function takeSharedFrames(): boolean {
  const webview = (globalThis as { chrome?: { webview?: WebView } }).chrome?.webview;
  if (!webview?.addEventListener || typeof VideoFrame === "undefined") return false;
  if (listening) return true;
  listening = true;
  webview.addEventListener("sharedbufferreceived", (e) => {
    const buffer = e.getBuffer();
    const { capture, width, height, timestamp } = e.additionalData ?? ({} as Partial<SharedFrame>);
    const take = capture === undefined ? undefined : takers.get(capture);
    try {
      // Copies the picture, so the buffer can go back at once.
      if (take && width && height && timestamp !== undefined) {
        take(
          new VideoFrame(buffer, {
            format: "NV12",
            codedWidth: width,
            codedHeight: height,
            timestamp,
            layout: [
              { offset: HEADER, stride: width },
              { offset: HEADER + width * height, stride: width },
            ],
            colorSpace: { primaries: "bt709", transfer: "bt709", matrix: "bt709", fullRange: false },
          }),
        );
      }
    } catch {
      // One frame that didn't come through: the next one comes.
    } finally {
      new Uint8Array(buffer, 0, 1)[0] = 0;
      webview.releaseBuffer?.(buffer);
    }
  });
  return true;
}

interface GeneratorTrack extends MediaStreamTrack {
  writable: WritableStream<VideoFrame>;
}

/**
 * Frames decoded straight to video and handed to the encoder as they are:
 * no canvas in between, which took hundreds of megabytes of graphics
 * memory. `null` where the window can't do that.
 */
function frameOutput(): Output | null {
  const Generator = (globalThis as { MediaStreamTrackGenerator?: new (o: { kind: "video" }) => GeneratorTrack }).MediaStreamTrackGenerator;
  if (!Generator || typeof ImageDecoder === "undefined" || typeof VideoFrame === "undefined") return null;
  const track = new Generator({ kind: "video" });
  const writer = track.writable.getWriter();
  let last: VideoFrame | null = null;
  // Frames from shared memory carry their capture time; a picture sent again goes on from it.
  let clock = 0;
  const show = async (picture: VideoFrame, timestamp = Math.round(performance.now() * 1000) + clock) => {
    const frame = new VideoFrame(picture, { timestamp });
    // The track closes a frame it took; one it refused (it's ending) is ours.
    await writer.write(frame).catch(() => frame.close());
  };
  let closed = false;
  return {
    track,
    async draw(picture) {
      if (picture instanceof VideoFrame) {
        if (closed) return picture.close();
        clock = picture.timestamp - Math.round(performance.now() * 1000);
        last?.close();
        last = picture;
        return show(picture, picture.timestamp);
      }
      const jpeg = picture;
      const decoder = new ImageDecoder({ data: jpeg, type: "image/jpeg", transfer: [jpeg] });
      try {
        const { image } = await decoder.decode();
        if (closed) return image.close();
        last?.close();
        last = image;
        await show(image);
      } finally {
        decoder.close();
      }
    },
    again: () => void (last && show(last)),
    close() {
      closed = true;
      last?.close();
      last = null;
      void writer.close().catch(() => {});
    },
  };
}

/** The same through a canvas, for a window without the above. */
function canvasOutput(): Output {
  const canvas = document.createElement("canvas");
  canvas.width = 2;
  canvas.height = 2;
  const ctx = canvas.getContext("2d", { alpha: false });
  // As many a second as a capture sends: frames go only when drawn, and the capture decides how often.
  const track = canvas.captureStream(MAX_FPS).getVideoTracks()[0];
  if (!ctx || !track) throw new Error("This window can't share a screen.");
  let last: ImageBitmap | null = null;
  let closed = false;
  const paint = (bitmap: ImageBitmap) => {
    if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
    }
    ctx.drawImage(bitmap, 0, 0);
  };
  return {
    track,
    async draw(picture) {
      const bitmap =
        picture instanceof VideoFrame
          ? await createImageBitmap(picture).finally(() => picture.close())
          : await createImageBitmap(new Blob([picture], { type: "image/jpeg" }));
      if (closed) return bitmap.close();
      paint(bitmap);
      last?.close();
      last = bitmap;
    },
    again: () => void (last && paint(last)),
    close() {
      closed = true;
      last?.close();
      last = null;
      // Lets go of the canvas's picture now, not when it's next cleaned up.
      canvas.width = 0;
      canvas.height = 0;
    },
  };
}

/** Shares `id` at up to `maxHeight` lines (0: as it is) and `maxFps`; the track ends when its window closes. */
export async function nativeCapture(id: string, maxHeight: number, maxFps: number): Promise<MediaStream> {
  const output = frameOutput() ?? canvasOutput();
  const { track } = output;
  const stream = new MediaStream([track]);
  const fps = Math.max(1, Math.min(MAX_FPS, maxFps || 30));
  let session = 0;
  let done = false;
  let busy = false;
  let pending: ArrayBuffer | VideoFrame | null = null;
  const drop = (p: ArrayBuffer | VideoFrame | null) => {
    if (p instanceof VideoFrame) p.close();
  };
  let lastDrawn = 0;
  let firstFrame = () => {};
  const ready = new Promise<void>((resolve) => (firstFrame = resolve));

  const redraw = setInterval(() => {
    if (done || busy || performance.now() - lastDrawn < REDRAW_MS) return;
    lastDrawn = performance.now();
    output.again();
  }, REDRAW_MS);

  const finish = () => {
    clearInterval(redraw);
    takers.delete(session);
    drop(pending);
    pending = null;
    output.close();
    sessions.delete(stream);
    if (session) void invoke("stop_capture", { session }).catch(() => {});
  };
  // Stopping the share (the call's Stop sharing) stops the capture too.
  const stopTrack = track.stop.bind(track);
  track.stop = () => {
    if (done) return;
    done = true;
    stopTrack();
    finish();
  };

  // New share options while sharing (resolution, frame rate) go to the capture itself, up or down.
  track.applyConstraints = async (c?: MediaTrackConstraints) => {
    const max = (v: ConstrainULong | ConstrainDouble | undefined) => (typeof v === "number" ? v : (v?.max ?? v?.ideal));
    const height = Math.round(Number(max(c?.height) ?? 0));
    const rate = Math.round(Number(max(c?.frameRate) ?? fps));
    if (session && !done) await invoke("set_capture_limits", { session, maxHeight: height, maxFps: rate });
  };

  const draw = async (picture: ArrayBuffer | VideoFrame) => {
    busy = true;
    try {
      await output.draw(picture);
      lastDrawn = performance.now();
      firstFrame();
    } catch {
      // One frame that didn't decode: the next one comes.
    }
    busy = false;
    if (pending && !done) {
      const next = pending;
      pending = null;
      void draw(next);
    }
  };

  const channel = new Channel<ArrayBuffer>();
  channel.onmessage = (bytes) => {
    if (done) return;
    // An empty message: the window closed, so the share ends as if stopped.
    if (bytes.byteLength === 0) {
      track.stop();
      track.dispatchEvent(new Event("ended"));
      return;
    }
    take(bytes);
  };
  // Only the newest frame waits while one is being drawn.
  const take = (picture: ArrayBuffer | VideoFrame) => {
    if (done) return drop(picture);
    if (!busy) return void draw(picture);
    drop(pending);
    pending = picture;
  };

  const shared = takeSharedFrames();
  try {
    session = await invoke<number>("start_capture", { id, maxHeight, maxFps: fps, shared, channel });
    if (shared) takers.set(session, take);
  } catch (e) {
    done = true;
    stopTrack();
    finish();
    throw e;
  }
  // Start with a picture rather than an empty frame, unless it's slow to come.
  await Promise.race([ready, new Promise((resolve) => setTimeout(resolve, 4000))]);
  if (!done) sessions.set(stream, session);
  return stream;
}
