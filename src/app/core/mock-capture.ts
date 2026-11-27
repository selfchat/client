/**
 * The browser preview's screens and app windows to share: drawn in code,
 * never your real ones. Each one's picture moves a little, so thumbnails
 * and a shared one look alive.
 */
import type { CaptureSource } from "./api";

type Sample = Omit<CaptureSource, "thumbnail"> & { draw: (ctx: CanvasRenderingContext2D, w: number, h: number, t: number) => void };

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
    width: 1600,
    height: 1000,
    primary: false,
    draw: appWindow("#1e1f1c", "#d7e3c8", ["app.ts", "const trip = plan(\"weekend\");", "trip.pack(list);", "await trip.go();"], "#2b2d29"),
  },
];

const THUMB_HEIGHT = 216;

/** The sample screens and windows, each with a fresh thumbnail. */
export function mockCaptureSources(): CaptureSource[] {
  const t = performance.now() / 1000;
  return SAMPLES.map(({ draw, ...s }) => {
    const canvas = document.createElement("canvas");
    canvas.height = THUMB_HEIGHT;
    canvas.width = Math.round((THUMB_HEIGHT * s.width) / s.height);
    draw(canvas.getContext("2d")!, canvas.width, canvas.height, t);
    return { ...s, thumbnail: canvas.toDataURL("image/jpeg", 0.8) };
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
