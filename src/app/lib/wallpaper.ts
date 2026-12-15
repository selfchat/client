/**
 * Wallpapers behind a chat or the home screen: how strong each may be on
 * each theme so text on it stays readable. Kept apart from the app so
 * `pnpm test:ui` can check it.
 */
import { BACKGROUNDS, isHex, luminance, mix, parseGradient, withLightness, type ThemeName } from "./readable-colors.ts";

/** The home screen's place; every other place is a chat's id. */
export const HOME = "home";
export const MAX_BLUR = 24;

const THEMES: ThemeName[] = ["graphite", "paper"];
/** What a picture is toned towards: darker on Graphite, lighter on Paper. */
const TONE: Record<ThemeName, string> = { graphite: "#000000", paper: "#ffffff" };

/**
 * How bright a wallpaper may get on Graphite, and how dark on Paper: no
 * further than the backgrounds names and messages are already readable on.
 */
export const LIMIT: Record<ThemeName, number> = {
  graphite: Math.max(...BACKGROUNDS.graphite.map(luminance)),
  paper: Math.min(...BACKGROUNDS.paper.map(luminance)),
};

const within = (c: string, theme: ThemeName) => (theme === "graphite" ? luminance(c) <= LIMIT.graphite : luminance(c) >= LIMIT.paper);

/**
 * How much of the tone covers a picture, 0 to 1, so that even its whitest
 * part on Graphite (or blackest on Paper) stays within the limit.
 */
export const PICTURE_TONE = Object.fromEntries(
  THEMES.map((t) => {
    const worst = t === "graphite" ? "#ffffff" : "#000000";
    let alpha = 0;
    while (alpha < 1 && !within(mix(TONE[t], worst, alpha), t)) alpha += 0.005;
    return [t, Math.round(alpha * 1000) / 1000];
  }),
) as Record<ThemeName, number>;

/** The colour as close to `c` as can sit behind text on `theme`: the same hue, darker on Graphite, lighter on Paper. */
export function behindText(c: string, theme: ThemeName): string {
  if (within(c, theme)) return c.toLowerCase();
  let [good, bad] = theme === "graphite" ? [0, 1] : [1, 0];
  for (let i = 0; i < 20; i++) {
    const mid = (good + bad) / 2;
    if (within(withLightness(c, mid), theme)) good = mid;
    else bad = mid;
  }
  return withLightness(c, good);
}

/** The worst a picture can be behind text, for checking. */
export function worstPicture(theme: ThemeName): string {
  return mix(TONE[theme], theme === "graphite" ? "#ffffff" : "#000000", PICTURE_TONE[theme]);
}

export const isPicture = (background: string) => background.startsWith("data:image/");

/**
 * CSS variables for a colour or gradient wallpaper, `--wall` and its
 * `-paper` twin. Nothing for a picture, or for one this version can't read.
 */
export function wallVars(background: string): Record<string, string> {
  const color = background.startsWith("color:") ? background.slice(6) : null;
  const g = parseGradient(background);
  const css = (t: ThemeName) =>
    isHex(color) ? behindText(color, t) : g ? `linear-gradient(${g.angle}deg, ${behindText(g.from, t)}, ${behindText(g.to, t)})` : null;
  const [dark, light] = [css("graphite"), css("paper")];
  return dark && light ? { "--wall": dark, "--wall-paper": light } : {};
}
