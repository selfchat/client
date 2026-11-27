/**
 * Video in a call: everyone's coming in, decoded onto canvases, and yours
 * going out from your camera. The window captures and encodes; the core
 * only carries the encoded frames (see lib/video-codec.ts and
 * src-tauri/src/video.rs).
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { create } from "zustand";
import { api, errorMessage, type CallInfo } from "./api";
import { useVideoSettings } from "./voice";
import { useCamera } from "../components/camera";
import { CAN_DO_VIDEO, VideoHub, VideoSender, pumpTrack } from "../lib/video-codec";
import { decodeVideoMessage, type VideoTrackName } from "../lib/video-frame";

/** Everyone's video coming in. */
export const videoHub = new VideoHub();

/** Your camera's picture for your own small view, and what went wrong with it. */
export const useMyVideo = create<{ camera: MediaStream | null; error: string | null; set: (s: Partial<{ camera: MediaStream | null; error: string | null }>) => void }>(
  (set) => ({ camera: null, error: null, set: (s) => set(s) }),
);

/**
 * Runs the call's video while there is a call: mount once, next to the
 * call bar. Video from the call reaches the decoders; your camera, while
 * it's on in the call, goes through the encoder to the call.
 */
export function useCallVideo(call: CallInfo | null) {
  const live = call?.state === "active";
  const id = call?.id;

  // Everyone's video, while the call is on.
  useEffect(() => {
    if (!live || !CAN_DO_VIDEO) return;
    let stop: (() => void) | null = null;
    let over = false;
    void api
      .watchVideo((bytes) => {
        const frame = decodeVideoMessage(bytes);
        if (frame) videoHub.push(frame);
      })
      .then((s) => (over ? s() : (stop = s)))
      .catch(() => {});
    return () => {
      over = true;
      stop?.();
      videoHub.reset();
    };
  }, [live, id]);

  // Someone's camera or screen went off: their next start begins afresh.
  const people = call?.people;
  useEffect(() => {
    for (const p of people ?? []) {
      if (!p.camera) videoHub.forget(VideoHub.key(p.identity, "camera"));
      if (!p.screen) videoHub.forget(VideoHub.key(p.identity, "screen"));
    }
  }, [people]);

  // Your camera, while it's on in the call.
  const { settings } = useVideoSettings();
  const cameraOn = live && !!call?.camera && CAN_DO_VIDEO;
  const cam = useCamera(settings, cameraOn);
  const setMine = useMyVideo((s) => s.set);
  useEffect(() => setMine({ camera: cameraOn ? cam.stream : null }), [cameraOn, cam.stream, setMine]);
  useEffect(() => {
    if (!cameraOn || !cam.error) return;
    // It couldn't start: say why, and turn it off again in the call.
    setMine({ error: cam.error });
    void api.setCallVideo("camera", false).catch(() => {});
  }, [cameraOn, cam.error, setMine]);
  useEffect(() => {
    if (!live) setMine({ error: null });
  }, [live, setMine]);

  const track = cam.stream?.getVideoTracks()[0];
  const limits = useRef(settings);
  limits.current = settings;
  useEffect(() => {
    const s = limits.current;
    if (!cameraOn || !track || !s) return;
    const sender = new VideoSender(
      "camera",
      { maxHeight: s.maxHeight, maxFps: s.maxFps },
      (bytes) => api.sendVideoFrame(bytes),
      (message) => setMine({ error: message }),
    );
    const stop = pumpTrack(track, sender);
    return () => {
      stop();
      sender.close();
    };
  }, [cameraOn, track, settings?.maxHeight, settings?.maxFps, setMine]);
}

/** Turns your camera on or off in the call, saying what went wrong if it can't. */
export async function setCamera(on: boolean) {
  useMyVideo.getState().set({ error: null });
  try {
    await api.setCallVideo("camera", on);
  } catch (e) {
    useMyVideo.getState().set({ error: errorMessage(e) });
  }
}

/** Whether a person's track has drawn a picture yet (so it can replace their picture). */
export function useVideoShowing(identity: string, track: VideoTrackName): boolean {
  const key = VideoHub.key(identity, track);
  return useSyncExternalStore(
    (f) => videoHub.subscribe(f),
    () => videoHub.lastDrawn.has(key),
  );
}

/** Of these people, whose cameras have drawn a picture: those can replace their picture. */
export function useShowingCameras(identities: string[]): string[] {
  const snapshot = useSyncExternalStore(
    (f) => videoHub.subscribe(f),
    () => identities.filter((id) => videoHub.lastDrawn.has(VideoHub.key(id, "camera"))).join("\n"),
  );
  return snapshot ? snapshot.split("\n") : [];
}
