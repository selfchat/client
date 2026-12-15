import assert from "node:assert/strict";
import { test } from "node:test";
import { MIN_CONTRAST, PALETTE, TEXT, contrast, readable, type ThemeName } from "./readable-colors.ts";
import { PICTURE_TONE, behindText, isPicture, wallVars, worstPicture } from "./wallpaper.ts";

const THEMES: ThemeName[] = ["graphite", "paper"];
// Times and hints use the secondary colour over a wallpaper (WallpaperArea).
const text = (t: ThemeName) => [TEXT[t][0]!, TEXT[t][1]!, ...PALETTE.map((c) => readable(c, t))];

test("text stays readable on the worst picture there could be", () => {
  for (const t of THEMES) {
    assert.ok(PICTURE_TONE[t] > 0 && PICTURE_TONE[t] < 1, `${t} still shows the picture`);
    for (const c of text(t)) assert.ok(contrast(c, worstPicture(t)) >= MIN_CONTRAST - 0.05, `${c} on ${t}: ${contrast(c, worstPicture(t))}`);
  }
});

test("text stays readable on any colour", () => {
  for (const t of THEMES)
    for (const wall of [...PALETTE, "#ffffff", "#000000", "#ffff00", "#0000ff", "#00ff00"])
      for (const c of text(t)) assert.ok(contrast(c, behindText(wall, t)) >= MIN_CONTRAST - 0.05, `${c} on ${wall}, ${t}`);
});

test("a colour that's already fine is left alone", () => {
  assert.equal(behindText("#101010", "graphite"), "#101010");
  assert.equal(behindText("#FAFAFA", "paper"), "#fafafa");
});

test("colours and gradients give CSS, and nothing else does", () => {
  assert.match(wallVars("color:#42d6f5")["--wall"]!, /^#[0-9a-f]{6}$/);
  assert.match(wallVars("gradient:#c8f542,#42d6f5,135")["--wall-paper"]!, /^linear-gradient\(135deg, #/);
  assert.deepEqual(wallVars("color:red"), {});
  assert.deepEqual(wallVars("data:image/webp;base64,AAAA"), {});
  assert.ok(isPicture("data:image/webp;base64,AAAA"));
});
