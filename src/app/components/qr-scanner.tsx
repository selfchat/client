import { useEffect, useRef, useState } from "react";
import { Camera } from "@selfchat/ui/icons";
import { Button, Spinner } from "@selfchat/ui";
import { cameraErrorText, cameraPlatform } from "../lib/camera";

/** How often to look at the camera for a QR code. */
const LOOK_EVERY_MS = 150;

type Detector = { detect(source: CanvasImageSource): Promise<{ rawValue: string }[]> };

/** The system's own QR reader, where the web view has one (Android, Chrome). */
function systemReader(): Detector | null {
  const BD = (globalThis as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
  try {
    return BD ? new BD({ formats: ["qr_code"] }) : null;
  } catch {
    return null;
  }
}

/**
 * Points the camera (the back one, on a phone) at a QR code and hands over
 * what it says. `accept` says whether it's the code wanted; anything else
 * keeps scanning, with `wrong` shown for a moment. The camera only runs
 * while this is on screen, and the system asks to allow it the first time.
 */
export function QrScanner({
  accept,
  onCode,
  wrong = "That isn't a selfchat code.",
  onCancel,
}: {
  accept: (text: string) => boolean;
  onCode: (text: string) => void;
  wrong?: string;
  onCancel?: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [miss, setMiss] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const done = useRef(false);
  // The latest callbacks, without restarting the camera when they change.
  const latest = useRef({ accept, onCode });
  latest.current = { accept, onCode };

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let missTimer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    done.current = false;
    setError(null);
    setReady(false);

    const reader = systemReader();
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    let jsQR: typeof import("jsqr").default | null = null;

    const read = async (v: HTMLVideoElement): Promise<string | null> => {
      if (reader) {
        const found = await reader.detect(v);
        return found[0]?.rawValue ?? null;
      }
      if (!ctx) return null;
      jsQR ??= (await import("jsqr")).default;
      // Small enough to be quick, big enough for a code across a room.
      const scale = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
      canvas.width = Math.round(v.videoWidth * scale);
      canvas.height = Math.round(v.videoHeight * scale);
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      return jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" })?.data ?? null;
    };

    const look = async () => {
      const v = video.current;
      if (stopped || done.current || !v) return;
      if (v.readyState >= 2 && v.videoWidth > 0) {
        try {
          const text = (await read(v))?.trim();
          if (text && !stopped && !done.current) {
            if (latest.current.accept(text)) {
              done.current = true;
              latest.current.onCode(text);
              return;
            }
            setMiss(true);
            clearTimeout(missTimer);
            missTimer = setTimeout(() => setMiss(false), 2500);
          }
        } catch {
          // A frame that couldn't be read: try the next one.
        }
      }
      timer = setTimeout(() => void look(), LOOK_EVERY_MS);
    };

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const v = video.current;
        if (!v) return;
        v.srcObject = stream;
        await v.play().catch(() => {});
        setReady(true);
        void look();
      } catch (e) {
        if (!stopped) setError(cameraErrorText(e, cameraPlatform(navigator.userAgent, navigator.maxTouchPoints > 1)));
      }
    })();

    return () => {
      stopped = true;
      clearTimeout(timer);
      clearTimeout(missTimer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [attempt]);

  return (
    <div className="flex flex-col gap-3">
      <div className="relative mx-auto aspect-square w-full max-w-[320px] overflow-hidden rounded-2xl border border-line bg-black">
        <video ref={video} playsInline muted className="size-full object-cover" aria-label="Camera" />
        {ready && !error && (
          // Where to hold the code.
          <span aria-hidden className="pointer-events-none absolute inset-[14%] rounded-2xl border-2 border-white/80 shadow-[0_0_0_999px_rgba(0,0,0,0.35)]" />
        )}
        {!ready && !error && (
          <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-[13px] text-white/80">
            <Spinner className="size-5" /> Starting the camera…
          </span>
        )}
        {error && (
          <span className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-5 text-center text-[13px] text-white/90">
            <Camera className="size-6" />
            {error}
            <Button size="sm" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </Button>
          </span>
        )}
      </div>
      <p role="status" className="min-h-5 text-center text-[13px] text-muted">
        {miss ? <span className="text-warning">{wrong}</span> : ready ? "Hold the QR code inside the square." : null}
      </p>
      {onCancel && (
        <Button variant="ghost" className="mx-auto" onClick={onCancel}>
          Cancel
        </Button>
      )}
    </div>
  );
}

/** Whether scanned or pasted text is a device or friend code (7KQ2-M9XD). */
export function isCodeText(text: string): boolean {
  return /^[0-9a-z]{4}-?[0-9a-z]{4}$/i.test(text.trim());
}
