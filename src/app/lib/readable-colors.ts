/**
 * Colours people pick for themselves: the name colour friends see, and the
 * My messages colour on this device. Any colour is made readable on each
 * theme by moving its lightness (hue and saturation stay) until text in it
 * has at least 4.5:1 contrast on every background it sits on. Kept apart
 * from the app so `pnpm test:ui` can check it.
 */

export type ThemeName = "graphite" | "paper";

/** The colours to pick from: one family, bright enough to tell apart on Graphite. */
export const PALETTE = [
  "#ff6b6b",
  "#ff8fa3",
  "#f57cd8",
  "#c9a2ff",
  "#9d8cff",
  "#7cb8ff",
  "#42d6f5",
  "#5ee6d0",
  "#5ee6a0",
  "#c8f542",
  "#f2b544",
  "#f5a742",
] as const;

/** Plain names for the palette, for screen readers and tooltips. */
export const PALETTE_NAMES: Record<(typeof PALETTE)[number], string> = {
  "#ff6b6b": "Red",
  "#ff8fa3": "Rose",
  "#f57cd8": "Pink",
  "#c9a2ff": "Lilac",
  "#9d8cff": "Violet",
  "#7cb8ff": "Sky",
  "#42d6f5": "Cyan",
  "#5ee6d0": "Aqua",
  "#5ee6a0": "Green",
  "#c8f542": "Volt",
  "#f2b544": "Amber",
  "#f5a742": "Orange",
};

/**
 * What names sit on, per theme (from `packages/ui/src/styles.css`): the
 * chat, panes, a hovered row and the selected row, and on Paper the window
 * ground. Keep in step with the theme tokens.
 */
export const BACKGROUNDS: Record<ThemeName, string[]> = {
  graphite: ["#070808", "#0f1211", "#161b1a", "#1e2422", "#242a28", "#282f2d"],
  paper: ["#e2e7e4", "#f6f8f7", "#ffffff", "#eef2f0", "#e9eeeb"],
};

/** Each theme's text colours, which must stay readable on a tinted message. */
export const TEXT: Record<ThemeName, string[]> = {
  graphite: ["#eef2f0", "#a6afab", "#929b97"],
  paper: ["#0f1211", "#4a534f", "#5f6964"],
};

/** The least contrast text needs (WCAG AA for normal text). */
export const MIN_CONTRAST = 4.5;

/**
 * How strongly My messages colour tints your own messages, 0 to 1, per
 * theme. Graphite tints with a dark shade of the colour (see [`tint`]), so it
 * can be stronger without lightening anything.
 */
export const TINT: Record<ThemeName, number> = { graphite: 0.5, paper: 0.1 };

/** The chat's own background, per theme. */
const CHAT: Record<ThemeName, string> = { graphite: "#161b1a", paper: "#ffffff" };

export function isHex(c: string | null | undefined): c is string {
  return !!c && /^#[0-9a-f]{6}$/i.test(c);
}

type Rgb = [number, number, number];

function rgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function hex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("")}`;
}

export function luminance(c: string): number {
  const [r, g, b] = rgb(c).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast between two colours, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** `top` laid over `bottom` at `alpha`. */
export function mix(top: string, bottom: string, alpha: number): string {
  const [t, b] = [rgb(top), rgb(bottom)];
  return hex([0, 1, 2].map((i) => t[i]! * alpha + b[i]! * (1 - alpha)) as Rgb);
}

function toHsl(c: string): [number, number, number] {
  const [r, g, b] = rgb(c).map((v) => v / 255) as Rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}

function fromHsl(h: number, s: number, l: number): string {
  if (s === 0) return hex([l * 255, l * 255, l * 255]);
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t: number) => {
    const u = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (u < 1 / 6) return p + (q - p) * 6 * u;
    if (u < 1 / 2) return q;
    if (u < 2 / 3) return p + (q - p) * (2 / 3 - u) * 6;
    return p;
  };
  return hex([channel(h + 1 / 3) * 255, channel(h) * 255, channel(h - 1 / 3) * 255]);
}

/** `c` with its lightness (0 to 1) changed: hue and saturation stay. */
export function withLightness(c: string, l: number): string {
  const [h, s] = toHsl(c);
  return fromHsl(h, s, l);
}

const readableOn = (c: string, theme: ThemeName) => BACKGROUNDS[theme].every((bg) => contrast(c, bg) >= MIN_CONTRAST);

/**
 * The colour as close to `c` as is readable on `theme`: lighter on
 * Graphite, darker on Paper, only as far as it needs to go.
 */
export function readable(c: string, theme: ThemeName): string {
  const key = theme + c;
  let found = worked.get(key);
  if (found === undefined) {
    if (worked.size > 500) worked.clear();
    worked.set(key, (found = workOut(c, theme)));
  }
  return found;
}

/** Colours worked out already: a chat asks for the same few for every message. */
const worked = new Map<string, string>();

function workOut(c: string, theme: ThemeName): string {
  if (readableOn(c, theme)) return c.toLowerCase();
  const [h, s, l] = toHsl(c);
  // Lightness that's surely readable: white on Graphite, black on Paper.
  let [bad, good] = theme === "graphite" ? [l, 1] : [l, 0];
  for (let i = 0; i < 20; i++) {
    const mid = (bad + good) / 2;
    if (readableOn(fromHsl(h, s, mid), theme)) good = mid;
    else bad = mid;
  }
  return fromHsl(h, s, good);
}

/**
 * The colour your own messages are tinted with on `theme`, laid over the
 * row at [`TINT`]. On Paper that's the colour itself. On Graphite it's the
 * same hue no brighter than the chat, so the tint shows the colour without
 * making the background lighter and the text harder to read.
 */
export function tint(c: string, theme: ThemeName): string {
  if (theme === "paper") return c.toLowerCase();
  const [h, s] = toHsl(c);
  const floor = luminance(CHAT.graphite);
  let [lo, hi] = [0, 0.5];
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (luminance(fromHsl(h, s, mid)) <= floor) lo = mid;
    else hi = mid;
  }
  return fromHsl(h, s, lo);
}

/** A gradient from one colour to another, at an angle (degrees, 0 to 359). */
export interface Gradient {
  from: string;
  to: string;
  angle: number;
}

/**
 * A gradient as it's saved and sent: `gradient:#rrggbb,#rrggbb,<angle>`,
 * the form a banner's gradient uses.
 */
export function gradientText(g: Gradient): string {
  return `gradient:${g.from.toLowerCase()},${g.to.toLowerCase()},${Math.round(((g.angle % 360) + 360) % 360)}`;
}

/** Reads a gradient colour, or null if `c` isn't one. */
export function parseGradient(c: string | null | undefined): Gradient | null {
  const m = /^gradient:(#[0-9a-f]{6}),(#[0-9a-f]{6}),(\d{1,3})$/i.exec(c ?? "");
  if (!m) return null;
  const angle = Number(m[3]);
  return angle < 360 ? { from: m[1].toLowerCase(), to: m[2].toLowerCase(), angle } : null;
}

/** A colour someone picked: one colour, or a gradient. */
export function isPicked(c: string | null | undefined): c is string {
  return isHex(c) || !!parseGradient(c);
}

/** One colour to stand for a picked one (a gradient's first): bars, swatches. */
export function mainColor(c: string | null | undefined): string | null {
  return isHex(c) ? c : (parseGradient(c)?.from ?? null);
}

/**
 * CSS variables for a picked colour, one per theme, for
 * `text-(--pick) [[data-theme=paper]_&]:text-(--pick-paper)`. A gradient
 * gives its first colour here (see [`nameStyle`] for text in a gradient).
 * Nothing for a colour that isn't one, so the usual colour shows.
 */
export function pickVars(c: string | null | undefined, name = "--pick"): Record<string, string> {
  const main = mainColor(c);
  if (!main) return {};
  return { [name]: readable(main, "graphite"), [`${name}-paper`]: readable(main, "paper") };
}

/** A gradient with each colour made readable on `theme`, as CSS. */
function cssGradient(g: Gradient, theme: ThemeName, color: (c: string, t: ThemeName) => string = readable): string {
  return `linear-gradient(${g.angle}deg, ${color(g.from, theme)}, ${color(g.to, theme)})`;
}

/**
 * How to show a name in its colour: a plain colour as text colour, a
 * gradient painted through the letters. Each colour is made readable on
 * the theme, so every part of the name is.
 */
export function nameStyle(c: string | null | undefined): { style: Record<string, string>; className: string } {
  const g = parseGradient(c);
  if (g) {
    return {
      style: { "--name-grad": cssGradient(g, "graphite"), "--name-grad-paper": cssGradient(g, "paper") },
      className: NAME_GRADIENT_CLASS,
    };
  }
  return isHex(c) ? { style: pickVars(c, "--name"), className: NAME_CLASS } : { style: {}, className: "text-fg" };
}

/**
 * CSS variables for My messages colour on a message row: `--mine` is the
 * row's background and `--mine-bar` the bar at its edge, each with a
 * `-paper` twin. Nothing for no colour.
 */
export function tintVars(c: string | null | undefined): Record<string, string> {
  const shade = (color: string, theme: ThemeName) => {
    const [r, g, b] = rgb(tint(color, theme));
    return `rgb(${r} ${g} ${b} / ${TINT[theme]})`;
  };
  const g = parseGradient(c);
  if (g) {
    // The same tint as one colour, blending from the first to the second.
    return { "--mine": cssGradient(g, "graphite", shade), "--mine-paper": cssGradient(g, "paper", shade), ...pickVars(c, "--mine-bar") };
  }
  if (!isHex(c)) return {};
  return { "--mine": shade(c, "graphite"), "--mine-paper": shade(c, "paper"), ...pickVars(c, "--mine-bar") };
}

/** Text in a picked colour: use with `pickVars(c, "--name")`, or [`nameStyle`]. */
export const NAME_CLASS = "text-(--name) [[data-theme=paper]_&]:text-(--name-paper)";

/** Text in a gradient: use with [`nameStyle`]. */
const NAME_GRADIENT_CLASS =
  "bg-clip-text text-transparent [background-image:var(--name-grad)] [[data-theme=paper]_&]:[background-image:var(--name-grad-paper)]";

/** One of your messages in My messages colour: use with `tintVars(c)`. */
export const MINE_CLASS =
  "[background:var(--mine)] shadow-[inset_2px_0_0_var(--mine-bar)] [[data-theme=paper]_&]:[background:var(--mine-paper)] [[data-theme=paper]_&]:shadow-[inset_2px_0_0_var(--mine-bar-paper)]";
