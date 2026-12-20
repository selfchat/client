/**
 * Made-up games for the browser preview's streams, drawn in code: a space
 * flight and a mountain race. Used by the sample gaming community
 * (mock-communities.ts) and for pictures of the app on the website.
 */

type Draw = (ctx: CanvasRenderingContext2D, t: number) => void;

export const GAME_SIZE: [number, number] = [1600, 900];
const [W, H] = GAME_SIZE;

/** The same "random" numbers every time, so a scene looks the same on every run. */
function dice(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

function label(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, size: number, color: string, weight = 600, align: CanvasTextAlign = "left") {
  ctx.font = `${weight} ${size}px Inter, system-ui, sans-serif`;
  ctx.textAlign = align;
  ctx.fillStyle = color;
  ctx.fillText(s, x, y);
  ctx.textAlign = "left";
}

/** A bar in a game's display: how full something is. */
function meter(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, value: number, color: string, name: string) {
  label(ctx, name, x, y - 12, 18, "rgba(255,255,255,0.75)", 500);
  ctx.fillStyle = "rgba(255,255,255,0.16)";
  ctx.beginPath();
  ctx.roundRect(x, y, w, 12, 6);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w * value, 12, 6);
  ctx.fill();
}

/* --------------------------- Space Trader --------------------------- */

const starDice = dice(41);
const STARS = Array.from({ length: 260 }, () => ({ a: starDice() * Math.PI * 2, d: starDice(), r: 0.6 + starDice() * 1.8, hue: 200 + starDice() * 60 }));
const ROCKS = Array.from({ length: 9 }, () => ({ a: starDice() * Math.PI * 2, d: starDice(), size: 26 + starDice() * 54, bumps: Array.from({ length: 9 }, () => 0.72 + starDice() * 0.36) }));

const spaceTrader: Draw = (ctx, t) => {
  const cx = W * 0.5 + Math.sin(t * 0.5) * 22;
  const cy = H * 0.46 + Math.cos(t * 0.4) * 14;
  const sky = ctx.createLinearGradient(0, 0, W, H);
  sky.addColorStop(0, "#0c1030");
  sky.addColorStop(0.55, "#1c1746");
  sky.addColorStop(1, "#09182e");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);
  // Clouds of gas.
  for (const [x, y, r, c] of [[0.2, 0.25, 520, "rgba(196,74,160,0.34)"], [0.72, 0.2, 460, "rgba(64,120,235,0.36)"], [0.42, 0.8, 560, "rgba(48,180,190,0.2)"]] as const) {
    const g = ctx.createRadialGradient(W * x, H * y, 0, W * x, H * y, r);
    g.addColorStop(0, c);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }
  // Stars streaming past.
  for (const s of STARS) {
    const p = (s.d + t * 0.045) % 1;
    const far = p * p * W * 0.78;
    const x = cx + Math.cos(s.a) * far;
    const y = cy + Math.sin(s.a) * far;
    ctx.strokeStyle = `hsla(${s.hue}, 90%, 88%, ${0.25 + p * 0.75})`;
    ctx.lineWidth = s.r * (0.5 + p);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(s.a) * p * 18, y + Math.sin(s.a) * p * 18);
    ctx.stroke();
  }
  // A ringed planet, lit from the left.
  const px = W * 0.74;
  const py = H * 0.34;
  const pr = 150;
  const ring = (from: number, to: number) => {
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(-0.35);
    ctx.scale(1, 0.26);
    ctx.lineWidth = 34;
    ctx.strokeStyle = "rgba(240,205,160,0.55)";
    ctx.beginPath();
    ctx.arc(0, 0, pr * 1.72, from, to);
    ctx.stroke();
    ctx.lineWidth = 8;
    ctx.strokeStyle = "rgba(255,235,205,0.75)";
    ctx.beginPath();
    ctx.arc(0, 0, pr * 1.45, from, to);
    ctx.stroke();
    ctx.restore();
  };
  ring(Math.PI, Math.PI * 2);
  const planet = ctx.createRadialGradient(px - 60, py - 60, 10, px, py, pr * 1.1);
  planet.addColorStop(0, "#ffcf9a");
  planet.addColorStop(0.5, "#e0754f");
  planet.addColorStop(1, "#4b1b3f");
  ctx.fillStyle = planet;
  ctx.beginPath();
  ctx.arc(px, py, pr, 0, Math.PI * 2);
  ctx.fill();
  ring(0, Math.PI);
  // Rocks to steer around.
  for (const r of ROCKS) {
    const p = (r.d + t * 0.07) % 1;
    const far = 120 + p * p * W * 0.6;
    const size = r.size * (0.25 + p * 1.5);
    ctx.save();
    ctx.globalAlpha = Math.min(1, p * 4);
    ctx.translate(cx + Math.cos(r.a) * far, cy + Math.sin(r.a) * far * 0.72);
    ctx.rotate(t * 0.4 + r.a);
    const g = ctx.createLinearGradient(-size, -size, size, size);
    g.addColorStop(0, "#b9a9b8");
    g.addColorStop(1, "#37304a");
    ctx.fillStyle = g;
    ctx.beginPath();
    r.bumps.forEach((b, i) => {
      const a = (i / r.bumps.length) * Math.PI * 2;
      ctx.lineTo(Math.cos(a) * size * b, Math.sin(a) * size * b);
    });
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  // A freighter ahead, with a marker around it.
  const fx = W * 0.4 + Math.sin(t * 0.7) * 60;
  const fy = H * 0.42 + Math.sin(t * 0.9) * 22;
  ctx.fillStyle = "#cfd8ea";
  ctx.beginPath();
  ctx.moveTo(fx - 46, fy + 8);
  ctx.lineTo(fx - 18, fy - 14);
  ctx.lineTo(fx + 52, fy - 4);
  ctx.lineTo(fx + 52, fy + 10);
  ctx.lineTo(fx - 18, fy + 18);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#7c89a8";
  ctx.fillRect(fx - 10, fy - 26, 34, 14);
  const flame = ctx.createRadialGradient(fx + 58, fy + 3, 0, fx + 58, fy + 3, 40);
  flame.addColorStop(0, "rgba(150,235,255,0.95)");
  flame.addColorStop(1, "rgba(60,140,255,0)");
  ctx.fillStyle = flame;
  ctx.fillRect(fx + 20, fy - 40, 90, 86);
  ctx.strokeStyle = "#9fe8ff";
  ctx.lineWidth = 3;
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
    ctx.beginPath();
    ctx.moveTo(fx + sx * 84, fy + sy * 38);
    ctx.lineTo(fx + sx * 84, fy + sy * 58);
    ctx.lineTo(fx + sx * 62, fy + sy * 58);
    ctx.stroke();
  }
  label(ctx, "Freighter Marigold", fx + 100, fy - 34, 20, "#bff0ff");
  label(ctx, `${(4.2 + Math.sin(t) * 0.1).toFixed(1)} km`, fx + 100, fy - 10, 18, "rgba(191,240,255,0.75)", 500);
  // The cockpit: struts and a dashboard.
  ctx.fillStyle = "#0a0d18";
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(130, 0);
  ctx.lineTo(40, H);
  ctx.lineTo(0, H);
  ctx.moveTo(W, 0);
  ctx.lineTo(W - 130, 0);
  ctx.lineTo(W - 40, H);
  ctx.lineTo(W, H);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(0, H);
  ctx.lineTo(0, H * 0.86);
  ctx.quadraticCurveTo(W / 2, H * 0.74, W, H * 0.86);
  ctx.lineTo(W, H);
  ctx.fill();
  ctx.strokeStyle = "rgba(120,190,255,0.35)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(0, H * 0.86);
  ctx.quadraticCurveTo(W / 2, H * 0.74, W, H * 0.86);
  ctx.stroke();
  // The radar in the middle.
  const rx = W / 2;
  const ry = H * 0.925;
  ctx.strokeStyle = "rgba(130,255,210,0.55)";
  ctx.lineWidth = 2;
  for (const r of [26, 52]) {
    ctx.beginPath();
    ctx.ellipse(rx, ry, r * 1.7, r * 0.75, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.fillStyle = "#82ffd2";
  for (let i = 0; i < 5; i++) {
    const a = t * 0.3 + i * 1.3;
    ctx.beginPath();
    ctx.arc(rx + Math.cos(a) * (24 + i * 13), ry + Math.sin(a) * (10 + i * 5), 4, 0, Math.PI * 2);
    ctx.fill();
  }
  meter(ctx, 190, H * 0.905, 250, 0.82, "#6fd3ff", "Shields");
  meter(ctx, 190, H * 0.955, 250, 0.56 + Math.sin(t * 0.8) * 0.05, "#ffb85c", "Fuel");
  label(ctx, `${Math.round(318 + Math.sin(t * 1.3) * 9)}`, W - 330, H * 0.94, 54, "#fff", 700);
  label(ctx, "m/s", W - 222, H * 0.94, 22, "rgba(255,255,255,0.7)", 500);
  label(ctx, "Cargo 18 / 24", W - 330, H * 0.97, 19, "rgba(255,255,255,0.7)", 500);
  label(ctx, "Deliver the spice crates to Port Halden", W / 2, 58, 24, "#fff", 600, "center");
  label(ctx, "12,480 credits", W / 2, 88, 20, "#ffd58a", 500, "center");
};

/* ---------------------------- Kart Cup 4 ---------------------------- */

const treeDice = dice(97);
const TREES = Array.from({ length: 26 }, () => ({ side: treeDice() > 0.5 ? 1 : -1, off: 1.25 + treeDice() * 1.6, d: treeDice(), tone: treeDice() }));
const RIVALS = [
  { d: 0.34, lane: -0.4, color: "#42d6f5", name: "Bob" },
  { d: 0.52, lane: 0.42, color: "#f54291", name: "Heidi" },
];

function kart(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, color: string) {
  ctx.fillStyle = "rgba(0,0,0,0.28)";
  ctx.beginPath();
  ctx.ellipse(x, y, s * 0.62, s * 0.12, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#1c1d22";
  ctx.beginPath();
  ctx.roundRect(x - s * 0.58, y - s * 0.34, s * 0.22, s * 0.34, s * 0.06);
  ctx.roundRect(x + s * 0.36, y - s * 0.34, s * 0.22, s * 0.34, s * 0.06);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x - s * 0.4, y - s * 0.42, s * 0.8, s * 0.3, s * 0.1);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.35)";
  ctx.fillRect(x - s * 0.32, y - s * 0.38, s * 0.64, s * 0.05);
  ctx.fillStyle = "#26272e";
  ctx.beginPath();
  ctx.roundRect(x - s * 0.16, y - s * 0.62, s * 0.32, s * 0.26, s * 0.08);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y - s * 0.74, s * 0.17, 0, Math.PI * 2);
  ctx.fill();
}

const kartCup: Draw = (ctx, t) => {
  const horizon = H * 0.44;
  const sky = ctx.createLinearGradient(0, 0, 0, horizon);
  sky.addColorStop(0, "#3a7fd9");
  sky.addColorStop(1, "#ffd9b0");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, horizon);
  ctx.fillStyle = "#fff3d6";
  ctx.beginPath();
  ctx.arc(W * 0.3, horizon - 130, 46, 0, Math.PI * 2);
  ctx.fill();
  // Mountains in three layers, the far ones paler.
  ([["#8aa4cf", 190, 1.7, 0.1], ["#5f7fa8", 140, 2.6, 1.9], ["#3f6a62", 86, 4.1, 4.2]] as const).forEach(([c, high, freq, shift]) => {
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.moveTo(0, horizon);
    for (let x = 0; x <= W; x += 16) {
      const u = (x / W) * freq * Math.PI + shift + t * 0.01 * freq;
      ctx.lineTo(x, horizon - (Math.abs(Math.sin(u)) * 0.65 + Math.abs(Math.sin(u * 2.3 + 1)) * 0.35) * high);
    }
    ctx.lineTo(W, horizon);
    ctx.fill();
  });
  // The road, in strips from the horizon down to you; it bends as you go.
  const bend = Math.sin(t * 0.35) * 260;
  const centre = (p: number) => W / 2 + bend * (1 - p) * (1 - p);
  const half = (p: number) => 26 + p * p * 560;
  for (let y = horizon; y < H; y += 3) {
    const p = (y - horizon) / (H - horizon);
    const z = 1 / (p + 0.06) + t * 5;
    const even = Math.floor(z * 1.6) % 2 === 0;
    ctx.fillStyle = even ? "#5fae57" : "#57a24f";
    ctx.fillRect(0, y, W, 3);
    const c = centre(p);
    const w = half(p);
    ctx.fillStyle = even ? "#f4f4f0" : "#e2483d";
    ctx.fillRect(c - w * 1.07, y, w * 2.14, 3);
    ctx.fillStyle = even ? "#565b66" : "#525762";
    ctx.fillRect(c - w, y, w * 2, 3);
    if (Math.floor(z * 1.6) % 4 < 2) {
      ctx.fillStyle = "#f3efe2";
      ctx.fillRect(c - w * 0.018, y, w * 0.036, 3);
    }
  }
  const items = [
    ...TREES.map((tree) => ({ p: ((tree.d + t * 0.16) % 1) ** 2.2, tree, rival: null as (typeof RIVALS)[number] | null })),
    ...RIVALS.map((rival) => ({ p: rival.d + Math.sin(t * 0.8 + rival.d * 9) * 0.04, tree: null as (typeof TREES)[number] | null, rival })),
  ].sort((a, b) => a.p - b.p);
  for (const { p, tree, rival } of items) {
    const y = horizon + p * (H - horizon);
    if (tree) {
      const x = centre(p) + tree.side * half(p) * tree.off;
      const s = 26 + p * 300;
      ctx.fillStyle = "#6b4a2f";
      ctx.fillRect(x - s * 0.06, y - s * 0.3, s * 0.12, s * 0.3);
      for (let i = 0; i < 3; i++) {
        ctx.fillStyle = `hsl(${138 + tree.tone * 18} ${34 + i * 4}% ${24 + i * 6}%)`;
        ctx.beginPath();
        ctx.moveTo(x - s * (0.42 - i * 0.09), y - s * (0.24 + i * 0.24));
        ctx.lineTo(x + s * (0.42 - i * 0.09), y - s * (0.24 + i * 0.24));
        ctx.lineTo(x, y - s * (0.68 + i * 0.24));
        ctx.fill();
      }
    } else if (rival) {
      const x = centre(p) + rival.lane * half(p);
      const s = 40 + p * 250;
      kart(ctx, x, y, s, rival.color);
      label(ctx, rival.name, x, y - s * 1.05, 18 + p * 10, "#fff", 600, "center");
    }
  }
  const lean = Math.sin(t * 0.9) * 46;
  kart(ctx, W / 2 + lean, H * 0.94, 270, "#f5a742");
  // Place, lap, time and the map of the track.
  label(ctx, "3", 70, 150, 130, "#fff", 800);
  label(ctx, "rd", 150, 104, 44, "#fff", 700);
  label(ctx, "Lap 2 of 3", 74, 196, 28, "#fff");
  const secs = 82 + t;
  label(ctx, `${Math.floor(secs / 60)}:${(secs % 60).toFixed(2).padStart(5, "0")}`, W - 70, 92, 46, "#fff", 700, "right");
  label(ctx, "Pinewood Pass", W - 70, 130, 24, "rgba(255,255,255,0.85)", 500, "right");
  ctx.strokeStyle = "rgba(255,255,255,0.9)";
  ctx.lineWidth = 9;
  ctx.beginPath();
  const at = (a: number): [number, number] => [W - 190 + Math.cos(a) * 92 + Math.cos(a * 2) * 22, H - 170 + Math.sin(a) * 66 + Math.sin(a * 3) * 14];
  for (let i = 0; i <= 60; i++) ctx.lineTo(...at((i / 60) * Math.PI * 2));
  ctx.stroke();
  ([["#f5a742", 0], ["#42d6f5", 0.5], ["#f54291", 0.85]] as const).forEach(([c, ahead]) => {
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.arc(...at(t * 0.2 + ahead), 11, 0, Math.PI * 2);
    ctx.fill();
  });
};

/** The preview's games by title, for someone streaming one. */
export const GAME_SCENES: Record<string, Draw> = { "Space Trader": spaceTrader, "Kart Cup 4": kartCup };
