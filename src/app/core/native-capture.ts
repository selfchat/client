/**
 * Sharing a screen or window chosen in selfchat's own picker, in the
 * desktop app: the app captures it natively (src-tauri/src/capture.rs) and
 * sends JPEG frames on a channel; they're drawn into a canvas, and the
 * canvas's video track is what the call shares, like any shared screen.
 */
import { Channel, invoke } from "@tauri-apps/api/core";
import type { CaptureSource } from "./api";

const sessions = new WeakMap<MediaStream, number>();

export async function shareGameAudio(stream: MediaStream, channel: string) {
  const session = sessions.get(stream);
  if (!session) throw new Error("Choose a game window to share its sound.");
  await invoke("share_game_audio", { session, channel });
}

export function detectGames() {
  return invoke<string[]>("detect_games");
}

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

/** Shares `id` at up to `maxHeight` lines (0: as it is) and `maxFps`; the track ends when its window closes. */
export async function nativeCapture(id: string, maxHeight: number, maxFps: number): Promise<MediaStream> {
  const canvas = document.createElement("canvas");
  canvas.width = 2;
  canvas.height = 2;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("This window can't draw a shared screen.");
  const fps = Math.max(1, Math.min(60, maxFps || 30));
  // Up to 60 a second: frames go only when drawn, and the capture decides how often.
  const stream = canvas.captureStream(60);
  const track = stream.getVideoTracks()[0];
  if (!track) throw new Error("This window can't share a screen.");

  let session = 0;
  let done = false;
  let busy = false;
  let pending: ArrayBuffer | null = null;
  let last: ImageBitmap | null = null;
  let lastDrawn = 0;
  let firstFrame = () => {};
  const ready = new Promise<void>((resolve) => (firstFrame = resolve));

  const paint = (bitmap: ImageBitmap) => {
    if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
    }
    ctx.drawImage(bitmap, 0, 0);
    lastDrawn = performance.now();
  };
  const redraw = setInterval(() => {
    if (!done && last && performance.now() - lastDrawn >= REDRAW_MS) paint(last);
  }, REDRAW_MS);

  const finish = () => {
    clearInterval(redraw);
    last?.close();
    last = null;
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

  const draw = async (bytes: ArrayBuffer) => {
    busy = true;
    try {
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
      if (done) {
        bitmap.close();
      } else {
        paint(bitmap);
        last?.close();
        last = bitmap;
        firstFrame();
      }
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
    // Only the newest frame waits while one is being drawn.
    if (busy) pending = bytes;
    else void draw(bytes);
  };

  try {
    session = await invoke<number>("start_capture", { id, maxHeight, maxFps: fps, channel });
  } catch (e) {
    done = true;
    stopTrack();
    clearInterval(redraw);
    throw e;
  }
  // Start with a picture rather than an empty frame, unless it's slow to come.
  await Promise.race([ready, new Promise((resolve) => setTimeout(resolve, 4000))]);
  if (!done) sessions.set(stream, session);
  return stream;
}
