/**
 * The camera, opened by the app's own window (see AGENTS.md: video is
 * captured and encoded in the web view, and only encoded frames go to the
 * core). Which camera to open, what to ask it for, and what to say when it
 * can't be opened. No React here, so it can be tested with `pnpm test:ui`.
 */

/** A camera the window can open. */
export type Camera = { id: string; name: string };

/** The choice the settings keep. */
export type CameraChoice = { camera: string | null; cameraName: string | null; maxHeight: number; maxFps: number };

/** Where the app is running, for the words about allowing the camera. */
export type CameraPlatform = "windows" | "mac" | "linux" | "ios" | "android";

/** The lines of picture you can limit video to, and their names. */
export const RESOLUTIONS = [
  { value: 360, label: "Low (360p)" },
  { value: 720, label: "HD (720p)" },
  { value: 1080, label: "Full HD (1080p)" },
] as const;

/** The frame rates you can limit video to. */
export const FRAME_RATES = [15, 24, 30] as const;

/**
 * The cameras in a device list, named. Before you've allowed the camera,
 * browsers hide the names, so those are numbered.
 */
export function camerasIn(devices: { kind: string; deviceId: string; label: string }[]): Camera[] {
  return devices
    .filter((d) => d.kind === "videoinput" && d.deviceId)
    .map((d, i) => ({ id: d.deviceId, name: d.label.trim() || `Camera ${i + 1}` }));
}

/**
 * The camera to open for a choice: the one with its id, or else the one
 * with its name (ids change when the camera list is reset), or the
 * system's (`null`) when it's gone.
 */
export function cameraFor(choice: Pick<CameraChoice, "camera" | "cameraName">, cameras: Camera[]): Camera | null {
  if (!choice.camera) return null;
  return cameras.find((c) => c.id === choice.camera) ?? cameras.find((c) => !!choice.cameraName && c.name === choice.cameraName) ?? null;
}

/** What to ask the camera for: the chosen one (or the system's), within your limits. */
export function videoConstraints(cameraId: string | null, maxHeight: number, maxFps: number): MediaTrackConstraints {
  return {
    ...(cameraId ? { deviceId: { exact: cameraId } } : {}),
    height: { ideal: maxHeight, max: maxHeight },
    frameRate: { ideal: maxFps, max: maxFps },
  };
}

/** Where to allow the camera, on each system. */
const ALLOW_IT: Record<CameraPlatform, string> = {
  windows: "Allow it in Settings › Privacy & security › Camera, and let desktop apps use it.",
  mac: "Allow it in System Settings › Privacy & Security › Camera, then open selfchat again.",
  linux: "Check your system's privacy settings for the camera, then try again.",
  ios: "Allow it in Settings › selfchat › Camera.",
  android: "Allow it in Settings › Apps › selfchat › Permissions.",
};

/** What to say when the camera can't be opened, from the error the window gave. */
export function cameraErrorText(error: unknown, platform: CameraPlatform): string {
  const name = error instanceof Error || (typeof error === "object" && error && "name" in error) ? String((error as { name: unknown }).name) : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return `selfchat isn't allowed to use your camera. ${ALLOW_IT[platform]}`;
    case "NotFoundError":
    case "OverconstrainedError":
      return "No camera was found. Plug one in, or check it's switched on.";
    case "NotReadableError":
    case "AbortError":
      return "Your camera couldn't start. Another app may be using it.";
    default:
      return "Your camera couldn't start.";
  }
}

/** Which system this is, from the window's user agent. */
export function cameraPlatform(userAgent: string, touch: boolean): CameraPlatform {
  if (/Android/.test(userAgent)) return "android";
  if (/iPhone|iPad/.test(userAgent) || (userAgent.includes("Macintosh") && touch)) return "ios";
  if (/Mac/.test(userAgent)) return "mac";
  return /Windows/.test(userAgent) ? "windows" : "linux";
}
