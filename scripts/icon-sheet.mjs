// Draws every icon in packages/ui/src/icons.tsx on one page, both themes,
// at 24 and 16 px: brand/icons/sheet.html. Also writes each icon the brand
// kit doesn't have yet as brand/icons/<name>.svg. Run `pnpm icons` after
// adding or changing an icon, and look at the sheet before you commit.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const source = readFileSync(new URL("../packages/ui/src/icons.tsx", import.meta.url), "utf8");
const icons = [...source.matchAll(/export const (\w+) = icon\("\w+", `([^`]*)`\);/g)].map(([, name, body]) => ({ name, body }));
if (icons.length === 0) throw new Error("No icons found in icons.tsx");

const svg = (body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const kebab = (name) => name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([A-Z])([A-Z][a-z])/g, "$1-$2").toLowerCase();

// The brand kit keeps its own names for the icons it started with.
const brandNames = new Set(["Check", "CheckIcon", "ArrowRight", "ChevronDown", "ChevronRight", "CornerUpLeft", "Download", "LogOut", "Plus", "Minus", "X", "MoreHorizontal", "MessageCircle", "SendHorizontal", "Paperclip", "Smile", "Copy", "Pencil", "Trash2", "Pin", "Inbox", "Bell", "File", "Mic", "MicOff", "Headphones", "Volume2", "Video", "Monitor", "Server", "LayoutGrid", "PanelRight", "SlidersHorizontal", "Search", "Users", "Lock", "KeyRound"]);
let written = 0;
for (const { name, body } of icons) {
  if (brandNames.has(name)) continue;
  const file = new URL(`../brand/icons/${kebab(name)}.svg`, import.meta.url);
  const text = svg(body) + "\n";
  if (!existsSync(file) || readFileSync(file, "utf8") !== text) {
    writeFileSync(file, text);
    written++;
  }
}

const cells = icons
  .map(({ name, body }) => `<figure class="${brandNames.has(name) ? "brand" : ""}">${svg(body)}<figcaption>${name}</figcaption></figure>`)
  .join("\n");
const sheet = `<!doctype html><html><head><meta charset="utf-8"><title>selfchat icons</title>
<style>
:root { --bg:#0f100e; --pane:#171816; --fg:#ecebe6; --muted:#9c9b94; --line:#2a2b27; --volt:#c8f560; }
body { margin:0; font:13px Inter, system-ui, sans-serif; background:var(--bg); color:var(--fg); }
.wrap { display:grid; grid-template-columns:1fr 1fr; }
section { padding:24px; }
section.paper { --bg:#f6f5f0; --pane:#ffffff; --fg:#1b1d1a; --muted:#6b6a63; --line:#e2e0d8; background:var(--bg); color:var(--fg); }
h2 { margin:0 0 4px; font-size:15px; } p { margin:0 0 16px; color:var(--muted); }
.grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(96px,1fr)); gap:8px; }
figure { margin:0; padding:14px 6px 8px; border:1px solid var(--line); border-radius:12px; background:var(--pane); display:flex; flex-direction:column; align-items:center; gap:8px; }
figure svg { width:24px; height:24px; }
figure.brand { border-color: color-mix(in oklab, var(--volt) 45%, var(--line)); }
figcaption { font-size:10.5px; color:var(--muted); text-align:center; word-break:break-word; }
.small svg { width:16px; height:16px; }
</style></head><body><div class="wrap">
<section><h2>Graphite</h2><p>${icons.length} icons at 24 px. Green outline: the brand kit's first set.</p><div class="grid">${cells}</div>
<h2 style="margin-top:24px">At 16 px (rows and buttons)</h2><div class="grid small">${cells}</div></section>
<section class="paper"><h2>Paper</h2><p>The same set on the light theme.</p><div class="grid">${cells}</div>
<h2 style="margin-top:24px">At 16 px</h2><div class="grid small">${cells}</div></section>
</div></body></html>
`;
writeFileSync(new URL("../brand/icons/sheet.html", import.meta.url), sheet);
console.log(`${icons.length} icons on brand/icons/sheet.html; ${written} SVG files written to brand/icons.`);
