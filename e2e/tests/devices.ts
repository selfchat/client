/**
 * Starting selfchat as several devices on one computer, and the steps every
 * test needs: making an account, becoming friends, sending.
 *
 * Each device is the debug build (`pnpm tauri build --debug --no-bundle`)
 * started with:
 * - SELFCHAT_PROFILE: its own data folder and key-store entry. Debug builds
 *   only ever use `dev-…` names, so an installed copy is never touched.
 * - WEBVIEW2_USER_DATA_FOLDER: its own web view, so each one gets its own
 *   debugging port.
 * - SELFCHAT_DEBUG_PORT: the web view's debugging port, which Playwright
 *   connects to (debug builds only).
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect, type Browser, type Page, type TestInfo } from "@playwright/test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const APP = process.env.SELFCHAT_APP ?? path.join(root, "target", "debug", process.platform === "win32" ? "selfchat-app.exe" : "selfchat-app");
const RUN = Date.now().toString(36);
let nextPort = 9300 + Math.floor(Math.random() * 200);
/** Every device started gets its own profile, so each test starts with fresh accounts. */
let started = 0;

export interface Device {
  name: string;
  /** Its own account on this computer, used once. */
  profile: string;
  page: Page;
  browser: Browser;
  child: ChildProcess;
  dir: string;
  log: string;
}

const running: Device[] = [];

/** Starts one device and waits for its window. */
async function start(name: string, info: TestInfo): Promise<Device> {
  if (!existsSync(APP)) throw new Error(`No app at ${APP}. Build it with: pnpm tauri build --debug --no-bundle`);
  const port = nextPort++;
  const profile = `e2e-${name.toLowerCase()}-${RUN}-${++started}`;
  const dir = mkdtempSync(path.join(tmpdir(), `selfchat-e2e-${name}-`));
  const log = info.outputPath(`${name}.log`);
  const child = spawn(APP, [], {
    // Debug builds write bindings to ../src/app/core relative to here.
    cwd: path.join(root, "src-tauri"),
    env: {
      ...process.env,
      SELFCHAT_PROFILE: profile,
      WEBVIEW2_USER_DATA_FOLDER: dir,
      // Debug builds open the web view's debugging port on this.
      SELFCHAT_DEBUG_PORT: String(port),
      RUST_LOG: "warn,selfchat_core=info,selfchat_app_lib=info",
      RUST_BACKTRACE: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const out = createWriteStream(log);
  child.stdout?.pipe(out);
  child.stderr?.pipe(out);

  let exited: string | null = null;
  child.on("exit", (code, signal) => (exited = `exited with ${code ?? signal}`));
  child.on("error", (e) => (exited = `couldn't start: ${e.message}`));
  // Wait for the web view's debugging port, then connect.
  let up = false;
  for (let i = 0; i < 120 && !up && !exited; i++) {
    up = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
    if (!up) await new Promise((r) => setTimeout(r, 1000));
  }
  if (!up) throw new Error(`${name}'s window never opened: the app ${exited ?? "kept running but its web view had no debugging port"} (see ${log})`);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  let page: Page | undefined;
  for (let i = 0; i < 60 && !page; i++) {
    page = browser.contexts()[0]?.pages()[0];
    if (!page) await new Promise((r) => setTimeout(r, 500));
  }
  if (!page) throw new Error(`${name} has no page`);
  // Confirms ("Delete this message?", "Block?") are answered yes.
  page.on("dialog", (d) => void d.accept());
  const device = { name, profile, page, browser, child, dir, log };
  running.push(device);
  return device;
}

/** Starts a device for each name, one after another. */
export async function devices(info: TestInfo, ...names: string[]): Promise<Device[]> {
  const out: Device[] = [];
  for (const n of names) out.push(await start(n, info));
  return out;
}

/**
 * Forgets a stopped device: its key-store entries and its data. Nothing uses
 * a profile twice, and Windows only keeps about 500 entries: once that's
 * full, no app can save a new one. Only this run's own `dev-e2e-…` names.
 */
function forget(profile: string) {
  if (process.platform !== "win32" || !process.env.APPDATA || !/^e2e-[a-z]+-[a-z0-9]+-\d+$/.test(profile)) return;
  for (const entry of ["device", "mailbox-device"]) spawnSync("cmdkey", [`/delete:${entry}-dev-${profile}.selfchat`], { stdio: "ignore" });
  for (const folder of [`dev-${profile}`, `dev-${profile}-mailbox`]) {
    try {
      rmSync(path.join(process.env.APPDATA, "app.selfchat.desktop", folder), { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
      // Still held by something: it's only a leftover.
    }
  }
}

/** Screenshots of every device when a test fails, then stops them all. */
export async function stopAll(info: TestInfo) {
  for (const d of running.splice(0)) {
    if (info.status !== info.expectedStatus) {
      const shot = await d.page.screenshot().catch(() => null);
      if (shot) await info.attach(`${d.name}.png`, { body: shot, contentType: "image/png" });
      await info.attach(`${d.name}.log`, { path: d.log, contentType: "text/plain" }).catch(() => {});
    }
    await d.browser.close().catch(() => {});
    const exited = new Promise((r) => (d.child.exitCode !== null ? r(null) : d.child.once("exit", r)));
    d.child.kill();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 10_000))]);
    forget(d.profile);
    // The web view's own processes can hold its folder a little longer.
    // It's a temporary folder, so a leftover never fails a test.
    try {
      rmSync(d.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    } catch {
      // Left for the system to clear.
    }
  }
}

/** Makes an account through the welcome screens, skipping the recovery words. */
export async function createAccount(d: Device) {
  const { page } = d;
  await page.getByRole("button", { name: /Create an account/ }).click();
  await page.getByPlaceholder("e.g. Alice").fill(d.name);
  await page.getByRole("button", { name: "Continue" }).click();
  // Protect your account: skipped in tests.
  await page.getByRole("button", { name: "Do this later" }).click();
  // Messages while you're offline: just this computer. The GIF step shows
  // only in a version that knows selfchat's GIF relay.
  await expect(page.getByRole("heading", { name: "Get messages while you're offline" })).toBeVisible();
  await page.getByText("Just this computer").click();
  await page.getByRole("button", { name: "Continue" }).click();
  // The Friends page opens first.
  await expect(page.getByRole("heading", { name: "Friends", exact: true })).toBeVisible();
  // A new account opens "Add a friend" by itself; tests open it when they need it.
  await expect(page.getByRole("heading", { name: "Add a friend", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Add a friend", exact: true })).toHaveCount(0);
}

/** The device's friend link, from the app itself. */
async function friendLink(d: Device): Promise<string> {
  return d.page.evaluate(async () => {
    const t = (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string) => Promise<{ full: string }> } })
      .__TAURI_INTERNALS__;
    return (await t.invoke("friend_link")).full;
  });
}

/** `a` adds `b` with b's link, through the Add a friend dialog. */
export async function addFriend(a: Device, b: Device) {
  const link = await friendLink(b);
  // Add friend lives on the Friends page.
  await a.page.getByRole("button", { name: /^Friends/ }).first().click();
  await a.page.getByRole("button", { name: "Add friend" }).first().click();
  await pasteFriendLink(a.page, link);
  await a.page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(a.page.getByPlaceholder(`Message ${b.name}`)).toBeVisible();
}

/** In the Add a friend dialog: switch from the code boxes to the link field and paste `link`. */
export async function pasteFriendLink(page: Page, link: string) {
  await page.getByRole("button", { name: "Have a link? Paste it instead" }).click();
  await page.getByPlaceholder("Paste their link").fill(link);
}

/** A friend or device code shown in blocks (its label reads "Code H 4 T P - 8 W Q N"), as 7KQ2-M9XD. */
export async function readCode(page: Page, timeout = 3 * 60 * 1000): Promise<string> {
  const shown = page.getByRole("img", { name: /^Code [A-Z0-9 -]+$/ }).first();
  await expect(shown).toBeVisible({ timeout });
  const label = (await shown.getAttribute("aria-label")) ?? "";
  const chars = label.replace(/^Code /, "").replace(/[^A-Z0-9]/g, "");
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}

/** Types a code into code boxes (one box per character; the dash isn't typed). */
export async function typeCode(page: Page, label: string, code: string) {
  await page.getByRole("textbox", { name: label }).fill(code.replace(/[^A-Za-z0-9]/g, ""));
}

/** Both add each other, so neither sees a request. */
export async function befriend(a: Device, b: Device) {
  await addFriend(a, b);
  await addFriend(b, a);
}

/** Opens a chat from the chat list. */
export async function openChat(d: Device, title: string) {
  await d.page.locator("button[aria-current], button").filter({ hasText: title }).first().click();
}

/** Types and sends a message in the open chat. */
export async function send(d: Device, text: string) {
  const box = d.page.locator("textarea[placeholder^='Message ']");
  await box.fill(text);
  await box.press("Enter");
}

/** Pastes a small text file into the open chat's message box and sends it. */
export async function sendFile(d: Device, name: string, content: string) {
  const box = d.page.locator("textarea[placeholder^='Message ']");
  await box.evaluate(
    (el, [name, content]) => {
      const dt = new DataTransfer();
      dt.items.add(new File([content], name, { type: "text/plain" }));
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    },
    [name, content],
  );
  await expect(d.page.getByText(name).first()).toBeVisible();
  await box.press("Enter");
}

/** A message in the open chat, by its text. */
export function message(d: Device, text: string) {
  return d.page.locator("[id^='msg-']").filter({ hasText: text }).first();
}
