import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUNDS, MIN_CONTRAST, PALETTE, TEXT, TINT, contrast, gradientText, isHex, isPicked, mainColor, mix, nameStyle, parseGradient, pickVars, readable, tint, tintVars, type ThemeName } from "./readable-colors.ts";

const THEMES: ThemeName[] = ["graphite", "paper"];

test("contrast matches the known extremes", () => {
  assert.equal(Math.round(contrast("#000000", "#ffffff")), 21);
  assert.equal(contrast("#777777", "#777777"), 1);
});

test("every palette colour is readable on every background of both themes", () => {
  for (const theme of THEMES)
    for (const c of PALETTE) {
      const r = readable(c, theme);
      for (const bg of BACKGROUNDS[theme]) assert.ok(contrast(r, bg) >= MIN_CONTRAST, `${c} → ${r} on ${bg} (${theme})`);
    }
});

test("any colour a friend sends is made readable, too light or too dark", () => {
  for (const c of ["#ffffff", "#000000", "#ffff00", "#000080", "#123456", "#808080"])
    for (const theme of THEMES)
      for (const bg of BACKGROUNDS[theme]) assert.ok(contrast(readable(c, theme), bg) >= MIN_CONTRAST, `${c} on ${bg} (${theme})`);
});

test("a colour that's already readable stays as it is", () => {
  assert.equal(readable("#7CB8FF", "graphite"), "#7cb8ff");
  assert.equal(readable("#0f1211", "paper"), "#0f1211");
});

test("light colours get darker on Paper and dark ones lighter on Graphite", () => {
  const lum = (c: string) => contrast(c, "#000000");
  assert.ok(lum(readable("#c8f542", "paper")) < lum("#c8f542"));
  assert.ok(lum(readable("#1a2a6c", "graphite")) > lum("#1a2a6c"));
});

test("text stays readable on messages tinted with any palette colour", () => {
  // Messages sit on the chat, or a hovered row (hover at 60%).
  const chat: Record<ThemeName, string[]> = {
    graphite: ["#171c1a", mix("#212826", "#171c1a", 0.6)],
    paper: ["#ffffff", mix("#e9eeeb", "#ffffff", 0.6)],
  };
  for (const theme of THEMES)
    for (const c of PALETTE)
      for (const bg of chat[theme]) {
        const tinted = mix(tint(c, theme), bg, TINT[theme]);
        for (const fg of TEXT[theme]) {
          assert.ok(contrast(fg, tinted) >= MIN_CONTRAST, `${fg} on ${c} over ${bg} (${theme}): ${contrast(fg, tinted).toFixed(2)}`);
        }
      }
});

test("the tint still shows the colour", () => {
  for (const theme of THEMES)
    for (const c of PALETTE) assert.notEqual(mix(tint(c, theme), theme === "paper" ? "#ffffff" : "#171c1a", TINT[theme]), theme === "paper" ? "#ffffff" : "#171c1a", c);
});

test("only #rrggbb is a colour; anything else leaves the usual one", () => {
  assert.ok(isHex("#7cb8ff"));
  for (const bad of [null, undefined, "", "red", "#fff", "#7cb8ffaa"]) assert.ok(!isHex(bad));
  assert.deepEqual(pickVars("red"), {});
  assert.deepEqual(Object.keys(pickVars("#7cb8ff", "--name")), ["--name", "--name-paper"]);
});

test("a message row gets a background and a bar for each theme", () => {
  assert.deepEqual(tintVars(null), {});
  const v = tintVars("#7cb8ff");
  assert.deepEqual(Object.keys(v).sort(), ["--mine", "--mine-bar", "--mine-bar-paper", "--mine-paper"]);
  assert.match(v["--mine-paper"]!, /^rgb\(124 184 255 \/ 0\.1\)$/);
});

test("a gradient is read and written in the banner's form", () => {
  const g = { from: "#FF6B6B", to: "#7cb8ff", angle: 450 };
  assert.equal(gradientText(g), "gradient:#ff6b6b,#7cb8ff,90");
  assert.deepEqual(parseGradient("gradient:#ff6b6b,#7cb8ff,90"), { from: "#ff6b6b", to: "#7cb8ff", angle: 90 });
  assert.equal(parseGradient("gradient:#ff6b6b,#7cb8ff,360"), null);
  assert.equal(parseGradient("#ff6b6b"), null);
  assert.ok(isPicked("gradient:#ff6b6b,#7cb8ff,90") && isPicked("#ff6b6b") && !isPicked("red") && !isPicked(null));
  assert.equal(mainColor("gradient:#ff6b6b,#7cb8ff,90"), "#ff6b6b");
});

test("both ends of a gradient name are readable on each theme", () => {
  const style = nameStyle("gradient:#ffff00,#000080,45").style;
  for (const [theme, key] of [["graphite", "--name-grad"], ["paper", "--name-grad-paper"]] as const) {
    const stops = style[key].match(/#[0-9a-f]{6}/g) ?? [];
    assert.equal(stops.length, 2, style[key]);
    for (const c of stops) for (const bg of BACKGROUNDS[theme]) assert.ok(contrast(c, bg) >= MIN_CONTRAST, `${c} on ${bg} (${theme})`);
  }
  assert.ok(style["--name-grad"].startsWith("linear-gradient(45deg"));
});

test("plain and missing name colours keep their old styles", () => {
  assert.deepEqual(nameStyle("#7cb8ff").style, pickVars("#7cb8ff", "--name"));
  assert.equal(nameStyle(null).className, "text-fg");
});

test("My messages colour can be a gradient, with its bar in the first colour", () => {
  const vars = tintVars("gradient:#ff6b6b,#7cb8ff,90");
  assert.ok(vars["--mine"].startsWith("linear-gradient(90deg, rgb("));
  assert.ok(vars["--mine-paper"].startsWith("linear-gradient(90deg, rgb("));
  assert.equal(vars["--mine-bar"], pickVars("#ff6b6b", "--mine-bar")["--mine-bar"]);
});
