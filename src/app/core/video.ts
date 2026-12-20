/**
 * Video in a call: everyone's coming in, decoded onto canvases, and yours
 * going out from your camera and your shared screen. The window captures
 * and encodes (on the graphics card where it can, in the best codec the
 * other side can play), and quality adapts to the connection on its own.
 * The core only carries the encoded frames (see lib/video-codec.ts and
 * src-tauri/src/video.rs).
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { create } from "zustand";
import { api, errorMessage, type CallInfo } from "./api";
import { useVideoSettings } from "./voice";
import { useCamera } from "../components/camera";
import { CAN_DO_VIDEO, SAY_WITHIN_MS, VideoHub, VideoSender, capabilities, commonCodecs, pumpTrack, setChosenCodec, setHardwareAcceleration, type CodecFamily, type SenderInfo } from "../lib/video-codec";
import { decodeVideoMessage, type VideoTrackName } from "../lib/video-frame";

/** The sharpest camera picture sent in a group call of three or more. */
const GROUP_MAX_HEIGHT = 720;
/** With this many others' cameras on, yours is at most this tall. */
const MANY_CAMERAS = 4;
const MANY_MAX_HEIGHT = 360;

/** Everyone's video coming in. A track that can't be decoded any more asks its sender for a keyframe. */
export const videoHub = new VideoHub((identity, track) => void api.askForKeyframe(identity, track).catch(() => {}));

type MyVideo = {
  camera: MediaStream | null;
  error: string | null;
  /** How your camera and screen are being sent right now, for Call details. */
  sending: Partial<Record<VideoTrackName, SenderInfo>>;
  set: (s: Partial<Omit<MyVideo, "set">>) => void;
};

/** Your camera's picture for your own small view, and what went wrong with it. */
export const useMyVideo = create<MyVideo>((set) => ({ camera: null, error: null, sending: {}, set: (s) => set(s) }));

/** How you chose to share your screen. */
export type ShareOptions = {
  /** The most lines to send; 0 sends it as it is. */
  maxHeight: number;
  maxFps: number;
  /** Include the sound of what you share, in a voice channel: the app's, or a whole screen's (every app's but selfchat's). */
  sound?: boolean;
};

/** The screen, window or tab you're sharing, while you share it. */
export const useScreenShare = create<{
  withAudio?: boolean;
  stream: MediaStream | null;
  options: ShareOptions | null;
  /** What it is, in a word or two ("Screen 1", an app's name), where known. */
  what: string | null;
  /** The app's icon, where known. */
  icon?: string | null;
}>(() => ({ stream: null, options: null, what: null, icon: null }));

/**
 * Asks the system which screen, window or tab to share (its own picker),
 * at your chosen quality. Rejects if you cancel or it isn't allowed.
 */
export async function chooseScreen(options: ShareOptions): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getDisplayMedia) throw new Error("Screen sharing isn't available on this device yet.");
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: {
      frameRate: { ideal: options.maxFps, max: options.maxFps },
      ...(options.maxHeight > 0 ? { height: { ideal: options.maxHeight, max: options.maxHeight } } : {}),
    },
    audio: false,
    // Offer everything: whole screens, windows and tabs, but not this window.
    selfBrowserSurface: "exclude",
    surfaceSwitching: "include",
    monitorTypeSurfaces: "include",
  } as DisplayMediaStreamOptions);
  // Sharp text to start; the sender switches to motion when a game or a video plays.
  const track = stream.getVideoTracks()[0];
  if (track) track.contentHint = "detail";
  return stream;
}

/**
 * Shares a stream you chose in the call. Already sharing, it takes the old
 * one's place: the others see the new screen or app without the share
 * stopping.
 */
export async function startScreenShare(stream: MediaStream, options: ShareOptions, what: string | null = null, icon: string | null = null) {
  useMyVideo.getState().set({ error: null });
  const before = useScreenShare.getState().stream;
  useScreenShare.setState({ stream, options, what, icon, withAudio: false });
  before?.getTracks().forEach((t) => t.stop());
  // Stopping from the system's own "Stop sharing" (or its window closing) ends it here too, unless it was already switched away from.
  stream.getVideoTracks()[0]?.addEventListener("ended", () => {
    if (useScreenShare.getState().stream === stream) void stopScreenShare();
  });
  if (before) return;
  try {
    await api.setCallVideo("screen", true);
  } catch (e) {
    void stopScreenShare();
    useMyVideo.getState().set({ error: errorMessage(e) });
  }
}

/** Stops sharing your screen. */
export async function stopScreenShare() {
  const { stream } = useScreenShare.getState();
  stream?.getTracks().forEach((t) => t.stop());
  useScreenShare.setState({ stream: null, options: null, what: null, icon: null, withAudio: false });
  await api.setCallVideo("screen", false).catch(() => {});
}

/** Tells the core which codecs this device can decode, once found. */
let toldDecodes = false;
function tellDecodes() {
  if (toldDecodes || !CAN_DO_VIDEO) return;
  toldDecodes = true;
  void capabilities()
    .then((c) => api.setVideoDecodes(c.decodes))
    .catch(() => (toldDecodes = false));
}

/**
 * The codec families everyone in your call or voice channel can decode,
 * the same way in both. Looks again once someone new has had time to say.
 */
function useReceivers(call: CallInfo | null): string {
  const came = useRef<{ call: string | null; at: Map<string, number> }>({ call: null, at: new Map() });
  const [, again] = useState(0);
  const id = call?.id ?? null;
  if (came.current.call !== id) came.current = { call: id, at: new Map() };
  const at = came.current.at;
  const people = call?.people ?? [];
  const now = performance.now();
  for (const key of [...at.keys()]) if (people.every((p) => p.identity !== key)) at.delete(key);
  for (const p of people) if (!at.has(p.identity)) at.set(p.identity, now);
  const told = people.map((p) => ({ codecs: (p.videoCodecs ?? []) as CodecFamily[], hereMs: now - at.get(p.identity)! }));
  const waits = told.filter((p) => p.codecs.length === 0 && p.hereMs < SAY_WITHIN_MS).map((p) => SAY_WITHIN_MS - p.hereMs);
  const wait = waits.length > 0 ? Math.min(...waits) : null;
  useEffect(() => {
    if (wait == null) return;
    const t = setTimeout(() => again((n) => n + 1), wait + 10);
    return () => clearTimeout(t);
  }, [wait]);
  return commonCodecs(told).join(",");
}

/** One of your tracks going out while it's on: encoded, adapted, sent. */
function useSender(
  name: VideoTrackName,
  track: MediaStreamTrack | undefined,
  on: boolean,
  limits: { maxHeight: number; maxFps: number } | null,
  call: CallInfo | null,
) {
  const setMine = useMyVideo((s) => s.set);
  const sender = useRef<VideoSender | null>(null);
  useEffect(() => {
    if (!on || !track || !limits) return;
    const s = new VideoSender(name, limits, (bytes) => api.sendVideoFrame(bytes), (message) => setMine({ error: message }), {
      // A shared screen's capture follows what the sender worked out it's showing.
      onMotion: (motion) => (track.contentHint = motion ? "motion" : "detail"),
      // A game is shared for motion from the first frame (shareSource marks it).
      game: name === "screen" && track.contentHint === "motion",
    });
    sender.current = s;
    const stop = pumpTrack(track, s);
    // Its codec, size and bitrate, for Call details.
    const report = setInterval(() => {
      const info = s.info;
      if (info) setMine({ sending: { ...useMyVideo.getState().sending, [name]: info } });
    }, 1000);
    return () => {
      clearInterval(report);
      stop();
      s.close();
      sender.current = null;
      const rest = { ...useMyVideo.getState().sending };
      delete rest[name];
      setMine({ sending: rest });
    };
    // Limits change without starting again (setLimits below).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, track, !!limits, name, setMine]);
  // What the others can decode, and how the connection is doing.
  const codecs = useReceivers(call);
  useEffect(() => sender.current?.setReceivers(codecs ? (codecs.split(",") as CodecFamily[]) : []), [codecs, sender.current]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => sender.current?.setQuality(call?.quality ?? null), [call?.quality, sender.current]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (limits) sender.current?.setLimits(limits);
  }, [limits?.maxHeight, limits?.maxFps]); // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * Runs the call's video while there is a call: mount once, next to the
 * corner. Video from the call reaches the decoders; your camera and
 * shared screen, while they're on in the call, go to the call.
 */
export function useCallVideo(call: CallInfo | null) {
  const live = call?.state === "active";
  const id = call?.id;
  useEffect(tellDecodes, []);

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
  // Your camera and shared screen, and everyone else's video, on the graphics card or not.
  const hardware = settings?.hardwareAcceleration ?? true;
  useEffect(() => setHardwareAcceleration(hardware), [hardware]);
  const codec = settings?.codec ?? null;
  useEffect(() => setChosenCodec(codec), [codec]);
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
  // With several people, at most 720p, so several cameras at once fit most
  // connections; smaller once there are many, as each shows smaller too.
  const crowded = !!call?.group && call.people.length >= 2;
  const most = (call?.people.filter((p) => p.camera).length ?? 0) >= MANY_CAMERAS ? MANY_MAX_HEIGHT : GROUP_MAX_HEIGHT;
  const cameraLimits = settings
    ? { maxHeight: crowded ? Math.min(settings.maxHeight || most, most) : settings.maxHeight, maxFps: settings.maxFps }
    : null;
  useSender("camera", cam.stream?.getVideoTracks()[0], cameraOn, cameraLimits, call);

  // Your shared screen, while it's on in the call. A call that ends stops it.
  const share = useScreenShare();
  const screenOn = live && !!call?.screen && !!share.stream && CAN_DO_VIDEO;
  useSender("screen", share.stream?.getVideoTracks()[0], screenOn, share.options, call);
  useEffect(() => {
    if ((!call || !call.screen) && useScreenShare.getState().stream) void stopScreenShare();
  }, [call?.id, call?.chatId, call?.screen]);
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

/** Whether a person's track has drawn a picture lately (so it can replace their picture). */
export function useVideoShowing(identity: string, track: VideoTrackName): boolean {
  const key = VideoHub.key(identity, track);
  return useSyncExternalStore(
    (f) => videoHub.subscribe(f),
    () => videoHub.lastDrawn.has(key),
  );
}

/** Of these people, whose track has drawn a picture lately: those can replace their picture. */
export function useShowingTracks(identities: string[], track: VideoTrackName): string[] {
  const snapshot = useSyncExternalStore(
    (f) => videoHub.subscribe(f),
    () => identities.filter((id) => videoHub.lastDrawn.has(VideoHub.key(id, track))).join("\n"),
  );
  return snapshot ? snapshot.split("\n") : [];
}

/** Of these people, whose cameras show. */
export function useShowingCameras(identities: string[]): string[] {
  return useShowingTracks(identities, "camera");
}
