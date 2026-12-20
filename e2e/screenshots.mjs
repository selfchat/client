/**
 * Pictures of the app for the website and its docs, taken from the browser
 * preview's sample data, in both themes. Run `pnpm dev:browser`, then:
 *
 *   node e2e/screenshots.mjs <folder> [name ...]
 *
 * Writes <name>-dark.webp and <name>-light.webp, or one <name>.webp for
 * those in ONE_LOOK. Give names to retake only
 * those. Needs Chrome, which can encode the sample streams.
 */
import { writeFile, mkdir } from "node:fs/promises";
import { chromium } from "@playwright/test";

const [out, ...only] = process.argv.slice(2);
if (!out) throw new Error("Which folder should the pictures go in?");
const ORIGIN = "http://localhost:1420";

const wait = (p, ms) => p.waitForTimeout(ms);
const community = async (p, name, channel) => {
  await p.locator(`[aria-label="${name}"], [aria-label^="${name},"]`).first().click();
  await wait(p, 500);
  if (channel) await p.getByText(channel, { exact: true }).first().click();
  await wait(p, 900);
};
const friend = async (p, name) => {
  await p.locator("aside, nav, section").getByText(name, { exact: true }).first().click();
  await wait(p, 900);
};
const settings = async (p, page) => {
  await p.getByRole("button", { name: "Settings", exact: true }).first().click();
  await wait(p, 500);
  if (page) await p.getByRole("link", { name: page }).first().click();
  await wait(p, 700);
};

/** Each picture, and how to get there. */
const SHOTS = {
  // The overlay's own page over a game, with the app's side of it made up here.
  "gaming-overlay": async (p) => {
    const person = (name, color, rest) => ({ id: name.toLowerCase(), name, color, avatar: null, you: false, muted: false, deafened: false, ...rest });
    const view = {
      game: "voxelibre", corner: "topLeft", onlyTalking: false, direct: false,
      people: [person("Alice", "#c8f542", { you: true }), person("Bob", "#42d6f5"), person("Heidi", "#ff8fa3"), person("Erin", "#f54291"), person("Frank", "#42f5b0", { muted: true }), person("Dave", "#b07cf5")],
    };
    await p.addInitScript((view) => {
      const calls = [];
      window.__TAURI_INTERNALS__ = {
        transformCallback: (f) => calls.push(f) - 1,
        invoke: async (cmd, args) => {
          if (cmd === "overlay_view") return view;
          if (cmd === "plugin:event|listen" && args.event === "overlay-talking") setTimeout(() => calls[args.handler]({ event: args.event, id: 1, payload: { me: false, them: false, talking: ["bob", "heidi"] } }), 500);
          return 1;
        },
      };
    }, view);
    await p.setViewportSize({ width: 1280, height: 720 });
    await p.goto(`${ORIGIN}/overlay.html`);
    await p.evaluate(() => {
      document.body.style.background = "center / cover url(/app/core/mock-pictures/voxelibre-valley.webp)";
      document.documentElement.style.background = "none";
    });
    await wait(p, 2500);
  },
  "gaming-voice": async (p) => {
    await community(p, "Last Light Squad", "Squad one");
    await wait(p, 4500);
    await p.getByRole("button", { name: "Watch Bob's screen" }).click();
    await wait(p, 4000);
  },
  "gaming-chat": (p) => community(p, "Last Light Squad", "general"),
  "gaming-side-by-side": async (p) => {
    await community(p, "Last Light Squad", "Squad one");
    await wait(p, 4500);
    await p.getByRole("button", { name: "Watch Bob's screen" }).click();
    await wait(p, 2500);
    await p.getByRole("button", { name: "Watch Frank's screen" }).click();
    await wait(p, 2500);
    await p.getByRole("button", { name: "Show side by side" }).first().click();
    await wait(p, 2500);
  },
  "community-book-club": (p) => community(p, "Book club", "current-book"),
  "community-photography": async (p) => {
    await community(p, "Photography", "your-shots");
    await p.getByRole("button", { name: "Show picture" }).first().click();
  },
  "community-garden": (p) => community(p, "Garden swap", "general"),
  "direct-chat": (p) => friend(p, "Carol"),
  group: (p) => friend(p, "Weekend trip"),
  friends: async (p) => {
    await p.getByRole("button", { name: "Decline all" }).click().catch(() => {});
    await wait(p, 800);
  },
  "settings-shortcuts": (p) => settings(p, "Keyboard shortcuts"),
  "settings-voice": (p) => settings(p, "Voice and video"),
  "settings-games": (p) => settings(p, "Games"),
  "settings-appearance": (p) => settings(p, "Appearance"),
  "settings-privacy": (p) => settings(p, "Privacy"),
  "add-friend": async (p) => {
    await p.getByRole("button", { name: "Add friend" }).click();
    await wait(p, 900);
  },
  "new-community": async (p) => {
    await p.getByRole("button", { name: "Join or create a community" }).click();
    await p.getByText("Create a community", { exact: true }).click();
    await wait(p, 1200);
  },
  // The people in this one are all friends, so Call details knows their names.
  "call-details": async (p) => {
    await community(p, "Book club", "Reading hour");
    await wait(p, 20000);
    await p.locator('[aria-label^="Call details"]').first().click();
    await wait(p, 1500);
  },
  "share-screen": async (p) => {
    await community(p, "Last Light Squad", "Squad one");
    await wait(p, 3000);
    await p.getByRole("button", { name: "Share screen", exact: true }).first().click();
    await wait(p, 2500);
  },
};

/** The same in both themes: the overlay sits on a game. */
const ONE_LOOK = ["gaming-overlay"];

const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=default"] });
await mkdir(out, { recursive: true });
for (const theme of ["dark", "light"]) {
  for (const [name, go] of Object.entries(SHOTS)) {
    if (only.length && !only.includes(name)) continue;
    if (theme === "light" && ONE_LOOK.includes(name)) continue;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5, colorScheme: theme });
    const p = await context.newPage();
    await p.goto(`${ORIGIN}/?demo`);
    await wait(p, 2500);
    // Nothing that's only there in the preview, or only for a moment.
    await p.addStyleTag({ content: "[data-preview-badge], [role=status]:has(button) { display: none !important }" });
    await p.getByText("Browser preview", { exact: true }).evaluate((el) => (el.style.display = "none")).catch(() => {});
    await p.getByRole("button", { name: "Close", exact: true }).last().click({ timeout: 1500 }).catch(() => {});
    try {
      await go(p);
      await p.mouse.move(900, 2);
      await wait(p, 600);
      const png = (await p.screenshot()).toString("base64");
      const webp = await p.evaluate(async (data) => {
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
        const canvas = new OffscreenCanvas(image.width, image.height);
        canvas.getContext("2d").drawImage(image, 0, 0);
        const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/webp", quality: 0.86 })).arrayBuffer());
        let s = "";
        for (const b of bytes) s += String.fromCharCode(b);
        return btoa(s);
      }, png);
      const file = `${out}/${name}${ONE_LOOK.includes(name) ? "" : `-${theme}`}.webp`;
      await writeFile(file, Buffer.from(webp, "base64"));
      console.log("ok  ", name, theme, Math.round((webp.length * 3) / 4 / 1024), "KB");
    } catch (e) {
      console.log("FAIL", name, theme, e.message.split("\n")[0]);
    }
    await context.close();
  }
}
await browser.close();
