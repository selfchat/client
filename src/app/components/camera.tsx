/**
 * Your camera, opened by the window: the list of cameras, and a stream
 * from the chosen one that's only on while something shows it. Settings'
 * preview uses it now; video calls will too.
 */
import { useEffect, useRef, useState } from "react";
import { cameraErrorText, cameraFor, cameraPlatform, camerasIn, videoConstraints, type Camera, type CameraChoice } from "../lib/camera";
import { cn } from "@selfchat/ui";

const PLATFORM =
  typeof navigator === "undefined" ? "linux" : cameraPlatform(navigator.userAgent, navigator.maxTouchPoints > 1);

/** Whether this window can open a camera at all. */
export const CAN_USE_CAMERA = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

/** The cameras there are, kept up to date as they're plugged in and out. */
export function useCameras(): { cameras: Camera[]; refresh: () => void } {
  const [cameras, setCameras] = useState<Camera[]>([]);
  const refresh = () => {
    if (!CAN_USE_CAMERA) return;
    void navigator.mediaDevices
      .enumerateDevices()
      .then((d) => setCameras(camerasIn(d)))
      .catch(() => setCameras([]));
  };
  useEffect(() => {
    refresh();
    if (!CAN_USE_CAMERA) return;
    navigator.mediaDevices.addEventListener("devicechange", refresh);
    return () => navigator.mediaDevices.removeEventListener("devicechange", refresh);
  }, []);
  return { cameras, refresh };
}

export type CameraState = {
  stream: MediaStream | null;
  /** Asked for, and not answered yet (the system may be asking you). */
  opening: boolean;
  error: string | null;
  /** The chosen camera went away, so the system's is used instead. */
  fellBack: boolean;
  /** What the camera is actually sending, once it's on. */
  size: { width: number; height: number; fps: number } | null;
};

/**
 * A stream from your camera while `on`, following `choice`. Turning it off,
 * or leaving the page, stops the camera at once, so its light goes out. A
 * camera unplugged while it's on falls back to the system's.
 */
export function useCamera(choice: CameraChoice | undefined, on: boolean): CameraState & { cameras: Camera[] } {
  const { cameras, refresh } = useCameras();
  const [state, setState] = useState<CameraState>({ stream: null, opening: false, error: null, fellBack: false, size: null });
  const camerasRef = useRef(cameras);
  camerasRef.current = cameras;
  const [lost, setLost] = useState(0);
  const chosen = choice ? cameraFor(choice, cameras) : null;
  // A chosen camera that's no longer in the list: the system's instead.
  const missing = !!choice?.camera && cameras.length > 0 && !chosen;
  const id = chosen?.id ?? null;

  useEffect(() => {
    if (!on || !choice || !CAN_USE_CAMERA) {
      setState({ stream: null, opening: false, error: CAN_USE_CAMERA ? null : "Video isn't available on this device yet.", fellBack: false, size: null });
      return;
    }
    setState((s) => ({ ...s, opening: !s.stream, error: null }));
    let stopped = false;
    let stream: MediaStream | null = null;
    const open = async (cameraId: string | null) =>
      navigator.mediaDevices.getUserMedia({ video: videoConstraints(cameraId, choice.maxHeight, choice.maxFps), audio: false });
    void (async () => {
      try {
        let fellBack = missing || lost > 0;
        try {
          stream = await open(fellBack ? null : id);
        } catch (e) {
          // The chosen camera can't be opened, but another might.
          if (!id || (e as { name?: string }).name === "NotAllowedError") throw e;
          stream = await open(null);
          fellBack = true;
        }
        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const track = stream.getVideoTracks()[0];
        const s = track?.getSettings();
        track?.addEventListener("ended", () => setLost((n) => n + 1));
        setState({
          stream,
          opening: false,
          error: null,
          fellBack: fellBack && !!choice.camera,
          size: s?.width && s.height ? { width: s.width, height: s.height, fps: Math.round(s.frameRate ?? 0) } : null,
        });
        // Names show only once the camera is allowed.
        refresh();
      } catch (e) {
        if (!stopped) setState({ stream: null, opening: false, error: cameraErrorText(e, PLATFORM), fellBack: false, size: null });
      }
    })();
    return () => {
      stopped = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
    // `cameras` changes when names arrive; reopening for that would flicker.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, id, missing, lost, choice?.maxHeight, choice?.maxFps, choice?.camera]);

  // A new choice starts afresh: an unplugged camera only counts until then.
  useEffect(() => setLost(0), [choice?.camera]);
  return { ...state, cameras };
}

/** Your camera's picture, mirrored like a mirror, as people expect to see themselves. */
export function SelfView({ stream, className }: { stream: MediaStream | null; className?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (video.current) video.current.srcObject = stream;
  }, [stream]);
  return <video ref={video} autoPlay playsInline muted className={cn("h-full w-full -scale-x-100 object-cover", className)} />;
}
