/**
 * The browser preview's screens and app windows to share: drawn in code,
 * never your real ones. Each one's picture moves a little, so thumbnails
 * and a shared one look alive.
 */
import type { CaptureSource } from "./api";

type Sample = Omit<CaptureSource, "thumbnail" | "icon"> & {
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number, t: number) => void;
  /** The app icon's colour, for a window. */
  tint?: string;
};

const text = (ctx: CanvasRenderingContext2D, s: string, x: number, y: number, size: number, color: string, weight = 400) => {
  ctx.fillStyle = color;
  ctx.font = `${weight} ${size}px system-ui, sans-serif`;
  ctx.fillText(s, x, y);
};

/** A desktop: a wallpaper, a taskbar, and a window or two on it. */
function desktop(hue: number, windows: [number, number, number, number, string][]) {
  return (ctx: CanvasRenderingContext2D, w: number, h: number, t: number) => {
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, `hsl(${hue} 45% 30%)`);
    g.addColorStop(1, `hsl(${hue + 40} 50% 16%)`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    for (const [x, y, ww, wh, title] of windows) {
      const dx = Math.sin(t / 3 + x) * w * 0.004;
      ctx.fillStyle = "#f4f3ee";
      ctx.fillRect(x * w + dx, y * h, ww * w, wh * h);
      ctx.fillStyle = "#d9d7cf";
      ctx.fillRect(x * w + dx, y * h, ww * w, h * 0.045);
      text(ctx, title, x * w + dx + w * 0.012, y * h + h * 0.032, h * 0.024, "#2a2c28", 500);
      for (let i = 0; i < 5; i++) {
        ctx.fillStyle = "#c9c7bf";
        ctx.fillRect(x * w + dx + w * 0.015, y * h + h * (0.08 + i * 0.05), ww * w * (0.5 + ((i * 37) % 40) / 100), h * 0.018);
      }
    }
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(0, h * 0.95, w, h * 0.05);
    const clock = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    text(ctx, clock, w * 0.93, h * 0.983, h * 0.022, "#fff");
  };
}

/** An app's window: a title bar and its own kind of content. */
function appWindow(bg: string, fg: string, lines: string[], accent: string) {
  return (ctx: CanvasRenderingContext2D, w: number, h: number, t: number) => {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = accent;
    ctx.fillRect(0, 0, w, h * 0.07);
    lines.forEach((line, i) => text(ctx, line, w * 0.06, h * (0.2 + i * 0.09), h * (i === 0 ? 0.06 : 0.042), fg, i === 0 ? 600 : 400));
    // A caret blinking at the end, so it looks live.
    if (Math.floor(t * 2) % 2 === 0) {
      ctx.fillStyle = fg;
      ctx.fillRect(w * 0.06, h * (0.2 + lines.length * 0.09) - h * 0.035, w * 0.004, h * 0.045);
    }
  };
}

const SAMPLES: Sample[] = [
  { id: "screen-1", kind: "screen", name: "Screen 1", app: null, width: 2560, height: 1440, primary: true, draw: desktop(210, [[0.08, 0.1, 0.5, 0.6, "Packing list"], [0.5, 0.3, 0.42, 0.5, "Trip planner"]]) },
  { id: "screen-2", kind: "screen", name: "Screen 2", app: null, width: 1920, height: 1080, primary: false, draw: desktop(150, [[0.2, 0.15, 0.6, 0.65, "Photos"]]) },
  {
    id: "window-notes",
    kind: "window",
    name: "Packing list",
    app: "Notes",
    tint: "#e9b949",
    width: 1280,
    height: 800,
    primary: false,
    draw: appWindow("#f6f5f0", "#1b1d1a", ["Packing list", "• Tent and pegs", "• Stove and gas", "• Warm jackets"], "#e4e2da"),
  },
  {
    id: "window-planner",
    kind: "window",
    name: "Trip planner",
    app: "Web browser",
    tint: "#3d7be0",
    width: 1440,
    height: 900,
    primary: false,
    draw: appWindow("#eef3fb", "#14213d", ["Weekend trip", "Saturday: drive up, set up camp", "Sunday: lake walk", "Monday: home by 6"], "#c9d6ee"),
  },
  {
    id: "window-budget",
    kind: "window",
    name: "Trip budget",
    app: "Spreadsheet",
    tint: "#2f9e57",
    width: 1280,
    height: 720,
    primary: false,
    draw: appWindow("#f3faf3", "#173a1c", ["Trip budget", "Fuel        £60", "Campsite    £45", "Food        £80"], "#cfe8cf"),
  },
  {
    id: "window-editor",
    kind: "window",
    name: "app.ts",
    app: "Code editor",
    tint: "#8a63d2",
    width: 1600,
    height: 1000,
    primary: false,
    draw: appWindow("#1e1f1c", "#d7e3c8", ["app.ts", "const trip = plan(\"weekend\");", "trip.pack(list);", "await trip.go();"], "#2b2d29"),
  },
  {
    id: "device-capture",
    kind: "device",
    name: "Capture card",
    app: null,
    width: 1920,
    height: 1080,
    primary: false,
    draw: (ctx, w, h, t) => {
      // A game on a console: a sky, hills and a ball bouncing.
      ctx.fillStyle = "#6bb6ff";
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#3f9b4a";
      ctx.beginPath();
      ctx.ellipse(w * 0.3, h, w * 0.5, h * 0.35, 0, 0, Math.PI * 2);
      ctx.ellipse(w * 0.85, h, w * 0.45, h * 0.28, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffcf3a";
      ctx.beginPath();
      ctx.arc(w * (0.1 + ((t * 0.15) % 0.8)), h * (0.6 - Math.abs(Math.sin(t * 3)) * 0.3), h * 0.05, 0, Math.PI * 2);
      ctx.fill();
    },
  },
];

const THUMB_HEIGHT = 270;

/** An app's icon: a rounded square in its colour with its first letter. */
function iconFor(app: string, tint: string): string {
  const c = document.createElement("canvas");
  c.width = c.height = 32;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = tint;
  ctx.beginPath();
  ctx.roundRect(0, 0, 32, 32, 8);
  ctx.fill();
  text(ctx, app[0]!.toUpperCase(), 9, 23, 18, "#fff", 600);
  return c.toDataURL("image/png");
}

/** The sample screens and windows, each with a fresh thumbnail. */
export function mockCaptureSources(): CaptureSource[] {
  const t = performance.now() / 1000;
  return SAMPLES.map(({ draw, tint, ...s }) => {
    const icon = s.app && tint ? iconFor(s.app, tint) : null;
    // Devices show no picture until they're shared: looking would turn them on.
    if (s.kind === "device") return { ...s, thumbnail: null, icon };
    const canvas = document.createElement("canvas");
    canvas.height = THUMB_HEIGHT;
    canvas.width = Math.round((THUMB_HEIGHT * s.width) / s.height);
    draw(canvas.getContext("2d")!, canvas.width, canvas.height, t);
    return { ...s, thumbnail: canvas.toDataURL("image/jpeg", 0.8), icon };
  });
}

/** A sample screen or window as a live video stream, at up to `maxHeight` lines and `fps`. */
export function mockCaptureStream(id: string, maxHeight: number, fps: number): MediaStream {
  const sample = SAMPLES.find((s) => s.id === id) ?? SAMPLES[0]!;
  const scale = maxHeight > 0 ? Math.min(1, maxHeight / sample.height) : 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(sample.width * scale);
  canvas.height = Math.round(sample.height * scale);
  const ctx = canvas.getContext("2d")!;
  const t0 = performance.now();
  const paint = () => sample.draw(ctx, canvas.width, canvas.height, (performance.now() - t0) / 1000);
  paint();
  const stream = canvas.captureStream(fps);
  const timer = setInterval(paint, 1000 / Math.max(1, fps));
  const track = stream.getVideoTracks()[0];
  // Stopping the share stops drawing too.
  const stop = track?.stop.bind(track);
  if (track && stop) {
    track.stop = () => {
      clearInterval(timer);
      stop();
    };
  }
  return stream;
}
