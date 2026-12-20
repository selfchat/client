/**
 * Voice channels in a community, on a real community server: two people
 * join, one shares a running game in one click and the other watches.
 *
 * Runs only with SELFCHAT_COMMUNITY_SERVER set to a built
 * `selfchat-community` (from selfchat/community-server), on Windows.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { createAccount, devices, stopAll, type Device } from "./devices";

const SERVER = process.env.SELFCHAT_COMMUNITY_SERVER;
test.skip(!SERVER || process.platform !== "win32", "needs SELFCHAT_COMMUNITY_SERVER and Windows");

const dir = mkdtempSync(path.join(tmpdir(), "selfchat-community-"));
const started: ChildProcess[] = [];

function run(file: string, args: string[] = []): ChildProcess {
  const child = spawn(file, args, { stdio: ["ignore", "pipe", "pipe"] });
  started.push(child);
  return child;
}

test.afterEach(async ({}, info) => {
  await stopAll(info);
  for (const c of started.splice(0)) c.kill();
});
test.afterAll(async () => {
  await new Promise((r) => setTimeout(r, 1000));
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
});

/** Starts a community server and gives its owner link. */
async function communityServer(data = "server"): Promise<string> {
  const child = run(SERVER!, ["--data-dir", path.join(dir, data), "run", "--port", String(20000 + Math.floor(Math.random() * 20000)), "--no-dht"]);
  return new Promise((resolve, reject) => {
    let out = "";
    const read = (b: Buffer) => {
      out += b.toString();
      const link = /selfchat:\/\/community-owner\/\S+/.exec(out);
      if (link) resolve(link[0]);
    };
    child.stdout?.on("data", read);
    child.stderr?.on("data", read);
    child.on("exit", () => reject(new Error(`the community server stopped: ${out}`)));
  });
}

/** A stand-in game: a small window that keeps changing, in a game store's folder. */
function makeGame(): string {
  const apps = path.join(dir, "steamapps");
  const folder = path.join(apps, "common", "ChessFolder");
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(apps, "appmanifest_1.acf"), '"AppState"\n{\n\t"name"\t\t"Chess Masters"\n\t"installdir"\t\t"ChessFolder"\n}\n');
  const exe = path.join(folder, "Chess-Win64-Shipping.exe");
  const code = `
using System; using System.Drawing; using System.Runtime.InteropServices; using System.Windows.Forms;
public class Game : Form {
  int t;
  public Game() {
    Text = "A window title nobody should see"; ClientSize = new Size(1600, 900); DoubleBuffered = true;
    StartPosition = FormStartPosition.Manual; Location = new Point(40, 40);
    var timer = new Timer { Interval = 33 }; timer.Tick += (s, e) => { t++; Invalidate(); }; timer.Start();
  }
  // "front": comes to the front, as a game you start does. Windows doesn't always let it, so a
  // key press first, and a few tries, until it's been there once.
  static bool front;
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  protected override bool ShowWithoutActivation { get { return !front; } }
  protected override void OnShown(EventArgs e) {
    base.OnShown(e);
    if (!front) return;
    int tries = 0;
    var ask = new Timer { Interval = 400 };
    ask.Tick += (s, a) => {
      if (GetForegroundWindow() == Handle || ++tries > 20) { ask.Stop(); return; }
      keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero);
      SetForegroundWindow(Handle);
    };
    ask.Start();
  }
  protected override void OnPaint(PaintEventArgs e) {
    e.Graphics.Clear(Color.FromArgb(20, 90, 60));
    e.Graphics.FillEllipse(Brushes.Gold, 300 + (int)(200 * Math.Sin(t / 12.0)), 150 + (int)(90 * Math.Cos(t / 9.0)), 60, 60);
  }
  [STAThread] public static void Main(string[] args) { front = args.Length > 0; Application.Run(new Game()); }
}`;
  const source = path.join(dir, "game.cs");
  writeFileSync(source, code);
  execFileSync("powershell.exe", [
    "-NoProfile",
    "-Command",
    `Add-Type -Path '${source}' -OutputAssembly '${exe}' -OutputType WindowsApplication -ReferencedAssemblies System.Windows.Forms,System.Drawing`,
  ]);
  return exe;
}

const invoke = <T,>(d: Device, cmd: string, args: Record<string, unknown> = {}) =>
  d.page.evaluate(
    ([cmd, args]) =>
      (window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__.invoke(cmd as string, args),
    [cmd, args] as const,
  ) as Promise<T>;

/** No sound through this computer's speakers while the test runs. */
const quiet = (d: Device) => invoke(d, "set_deafened", { on: true }).catch(() => {});

/** The colour in the middle of a shared screen, once it draws. */
const picture = (d: Device, name: string) =>
  d.page.evaluate((name) => {
    const c = document.querySelector<HTMLCanvasElement>(`canvas[aria-label="${name}"]`);
    if (!c?.width) return null;
    const p = c.getContext("2d")?.getImageData(5, c.height - 8, 1, 1).data;
    return p ? { width: c.width, height: c.height, green: p[1]! > p[0]! + 20 } : null;
  }, name);

/** Counts the app's own sounds from now on: each is one or more notes started together. Voices play outside the window. */
const listen = (d: Device) =>
  d.page.evaluate(() => {
    const w = window as unknown as { sounds: number; counting?: boolean };
    w.sounds = 0;
    if (w.counting) return;
    w.counting = true;
    let last = -Infinity;
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (performance.now() - last > 150) w.sounds++;
      last = performance.now();
      return start.apply(this, args);
    };
  });
const heard = (d: Device) => d.page.evaluate(() => (window as unknown as { sounds: number }).sounds);

test("a voice channel: join, share a running game, watch it, and leave", async ({}, info) => {
  const shot = (d: Device, name: string) => d.page.screenshot({ path: info.outputPath(`${d.name}-${name}.png`) });
  const ownerLink = await communityServer();
  const game = makeGame();
  const [alice, bob] = (await devices(info, "Alice", "Bob")) as [Device, Device];
  await createAccount(alice);
  await createAccount(bob);

  // Both run on this computer, so both find the game: only Alice shows hers.
  await bob.page.evaluate(() => localStorage.setItem("selfchat-show-game", "0"));
  await bob.page.reload();

  // Alice makes the community through the app, and Bob joins with her invite.
  await alice.page.getByRole("button", { name: "Join or create a community" }).click();
  await alice.page.getByRole("menuitem", { name: "Create a community" }).click();
  await alice.page.getByRole("button", { name: /A friend's server/ }).click();
  await alice.page.getByRole("textbox", { name: "Owner link" }).fill(ownerLink);
  await alice.page.getByRole("textbox", { name: "Community name" }).fill("Game night");
  await alice.page.getByRole("button", { name: "Create community" }).click();
  await expect(alice.page.getByRole("button", { name: "Game night" }).first()).toBeVisible();
  const { id } = (await invoke<{ id: string }[]>(alice, "list_communities"))[0]!;
  const voice = await invoke<string>(alice, "create_community_channel", { communityId: id, name: "Table 1", voice: true, categoryId: null, roles: null });
  const invite = await invoke<{ link: string }>(alice, "create_community_invite", { communityId: id, maxUses: null, expiresAt: null });
  await bob.page.getByRole("button", { name: "Join or create a community" }).click();
  await bob.page.getByRole("menuitem", { name: "Join a community" }).click();
  await bob.page.getByRole("textbox", { name: "Invite link" }).fill(invite.link);
  await bob.page.getByRole("button", { name: "Join community" }).click();

  // Both join by clicking the channel. No bar over the window; the controls are in the corner.
  const room = (d: Device) => d.page.locator(`[data-voice-room="${voice}"]`);
  for (const d of [alice, bob]) {
    await quiet(d);
    await room(d).getByText("Table 1").click();
    await quiet(d);
    await expect(d.page.getByRole("button", { name: "Leave voice channel" }).first()).toBeVisible();
    await expect(d.page.getByRole("button", { name: /Make the call/ })).toHaveCount(0);
  }
  await expect(room(alice).getByText("Bob")).toBeVisible();
  await expect(room(bob).getByText("Alice")).toBeVisible();
  // The server passes screens on, so sharing is there for both.
  for (const d of [alice, bob]) await expect(d.page.getByRole("button", { name: "Share screen", exact: true }).first()).toBeEnabled();
  await shot(alice, "1-joined");

  // Nobody is talking: silence isn't sent on, and mustn't count as packets lost.
  await alice.page.waitForTimeout(12_000);
  for (const d of [alice, bob]) {
    const stats = await invoke<{ lossPercent: number; quality: string; connections: { lossPercent: number }[] }>(d, "call_stats");
    expect(stats.quality).toMatch(/good|excellent/);
    for (const c of [stats, ...stats.connections]) expect(c.lossPercent).toBeLessThan(5);
  }

  // Alice starts a game: it's found by its program, by itself, and Bob sees its name.
  run(game);
  await expect(alice.page.getByRole("button", { name: "Share Chess Masters" }).first()).toBeVisible({ timeout: 20_000 });
  await expect(room(bob).getByText("Playing Chess Masters")).toBeVisible();
  await expect(bob.page.getByText("A window title nobody should see")).toHaveCount(0);
  await shot(alice, "2-game");

  // One click shares it. Bob sees Live, and the game's picture. Both hear it start.
  await alice.page.waitForTimeout(5000);
  for (const d of [alice, bob]) await listen(d);
  await alice.page.getByRole("button", { name: "Share Chess Masters" }).first().click();
  await expect(alice.page.getByRole("button", { name: "Stop sharing" }).first()).toBeVisible();
  await expect(room(bob).getByText("Live")).toBeVisible();
  await expect.poll(() => picture(bob, "Alice's screen"), { timeout: 30_000 }).toMatchObject({ green: true });
  // A good connection sends it bigger than 720p: a poor one would hold it there.
  await expect.poll(async () => (await picture(bob, "Alice's screen"))?.height ?? 0, { timeout: 30_000 }).toBeGreaterThan(720);
  for (const d of [alice, bob]) await expect.poll(() => heard(d), { message: `${d.name} hears sharing start` }).toBe(1);
  await expect(alice.page.getByText(/with sound/)).toBeVisible();
  await expect(alice.page.getByRole("alert")).toHaveCount(0);
  await shot(alice, "3-sharing");
  await shot(bob, "3-sees-it");

  // Pointing at Alice opens her stream's card; Watch stream shows it large.
  // The list can still be moving as her picture arrives, so point again if it missed.
  await expect(async () => {
    await bob.page.mouse.move(0, 0);
    await room(bob).getByRole("listitem").filter({ hasText: "Alice" }).hover();
    await expect(bob.page.getByRole("dialog", { name: "Alice's stream" })).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 20_000 });
  await shot(bob, "4-card");
  await bob.page.getByRole("dialog", { name: "Alice's stream" }).getByRole("button", { name: "Watch stream" }).click();
  await expect(bob.page.getByRole("button", { name: "Show everyone" })).toBeVisible();
  await bob.page.waitForTimeout(800);
  await shot(bob, "5-watching");

  // The call goes on in a text channel, and clicking the voice channel only goes back.
  await bob.page.getByText("general", { exact: true }).first().click();
  await expect(bob.page.getByRole("button", { name: "Leave voice channel" })).toBeVisible();
  // The stream he's watching goes on, small, in a corner; clicking it goes back.
  const player = bob.page.getByRole("region", { name: "Alice's stream" });
  await expect(player).toBeVisible();
  await expect.poll(() => picture(bob, "Alice's screen"), { timeout: 30_000 }).toMatchObject({ green: true });
  await shot(bob, "6-text-channel");
  await player.getByRole("button", { name: "Back to Alice's stream" }).click();
  await expect(bob.page.getByRole("button", { name: "Show everyone" })).toBeVisible();
  await expect(player).toHaveCount(0);
  await bob.page.getByRole("button", { name: "Show everyone" }).click();
  await room(bob).getByText("Table 1").click();
  await bob.page.waitForTimeout(1000);
  await expect(room(alice).getByText("Bob")).toBeVisible();
  await expect.poll(() => picture(bob, "Alice's screen"), { timeout: 30_000 }).toMatchObject({ green: true });

  // Switching to another window through the picker, and an entire screen.
  await alice.page.getByRole("button", { name: "Screen sharing options" }).first().click();
  await alice.page.getByRole("menuitem", { name: "Share an entire screen…" }).click();
  await expect(alice.page.getByRole("tab", { name: "Entire screen" })).toHaveAttribute("aria-selected", "true");
  await expect(alice.page.getByRole("button", { name: /^Share (Screen 1|Your screen)$/ })).toBeVisible();
  await alice.page.keyboard.press("Escape");

  // Stopping ends it for both, and both hear that too.
  for (const d of [alice, bob]) await listen(d);
  await alice.page.getByRole("button", { name: "Stop sharing" }).first().click();
  await expect(room(bob).getByText("Live")).toHaveCount(0);
  await expect(bob.page.getByRole("button", { name: "Show everyone" })).toHaveCount(0);
  for (const d of [alice, bob]) await expect.poll(() => heard(d), { message: `${d.name} hears sharing stop` }).toBe(1);

  // Not showing the game any more: Bob stops seeing it.
  await expect(alice.page.getByRole("button", { name: "Game activity" })).toHaveCount(0);
  await alice.page.getByRole("button", { name: "Settings", exact: true }).first().click();
  await alice.page.getByRole("link", { name: "Games", exact: true }).click();
  await expect(alice.page.getByRole("region", { name: "Playing now" })).toBeVisible();
  await shot(alice, "7-games");
  // All of them, this community, or only this game: each switch hides it and shows it again.
  for (const name of ["Show the game I'm playing", /^Show your game in /, "Chess Masters"]) {
    const on = alice.page.getByRole("switch", { name, exact: true }).first();
    await on.click();
    await expect(room(bob).getByText("Playing Chess Masters")).toHaveCount(0);
    await on.click();
    await expect(room(bob).getByText("Playing Chess Masters")).toBeVisible({ timeout: 20_000 });
  }
  // A program that isn't a game can be added: the open ones are offered.
  await alice.page.getByRole("button", { name: "Add a game" }).click();
  await expect(alice.page.getByRole("dialog", { name: "Add a game" })).toBeVisible();
  await alice.page.waitForTimeout(1500);
  await shot(alice, "8-add");
  await alice.page.keyboard.press("Escape");
  await alice.page.waitForTimeout(500);
  await alice.page.keyboard.press("Escape");

  // Closing the game takes it away.
  started.find((c) => c.spawnfile === game)!.kill();
  await expect(room(bob).getByText("Playing Chess Masters")).toHaveCount(0, { timeout: 20_000 });

  // Leaving.
  await alice.page.getByRole("button", { name: "Leave voice channel" }).first().click();
  await expect(room(bob).getByText("Alice")).toHaveCount(0);
  await expect(alice.page.getByRole("button", { name: "Join voice channel" })).toBeVisible();
  await shot(alice, "9-left");

  // Out of voice, Bob still sees what Alice plays, in the member list.
  const playing = bob.page.locator('[aria-label*="Alice"][aria-label*="Playing Chess Masters"]');
  await bob.page.getByText("general", { exact: true }).first().click();
  const again = run(game);
  await expect(playing).toBeVisible({ timeout: 40_000 });
  await playing.click();
  await expect(bob.page.getByRole("dialog", { name: "Alice's profile" }).getByText("Chess Masters")).toBeVisible();
  await shot(bob, "10-profile");
  await bob.page.keyboard.press("Escape");
  again.kill();
  await expect(playing).toHaveCount(0, { timeout: 40_000 });
});

/**
 * What's on the screen over the stand-in game: the program in front, the
 * one a click at the overlay would reach, and a picture of the game's top
 * left corner.
 */
function overGame(file: string): { front: string; clicked: string } {
  const script = `
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class W {
  [StructLayout(LayoutKind.Sequential)] public struct P { public int X, Y; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(P p);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref P p);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public static uint Pid(IntPtr h) { uint pid; GetWindowThreadProcessId(h, out pid); return pid; }
}'
[void][W]::SetProcessDPIAware()
$h = [W]::GetForegroundWindow(); $p = New-Object W+P; [void][W]::ClientToScreen($h, [ref]$p)
$b = New-Object System.Drawing.Bitmap 420, 300; $g = [System.Drawing.Graphics]::FromImage($b)
$front = (Get-Process -Id ([W]::Pid($h))).ProcessName
if ($front -like 'Chess*') { $g.CopyFromScreen($p.X, $p.Y, 0, 0, $b.Size); $b.Save('${file}') }
$p.X += 60; $p.Y += 40
@{ front = $front; clicked = (Get-Process -Id ([W]::Pid([W]::WindowFromPoint($p)))).ProcessName } | ConvertTo-Json -Compress`;
  return JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-Command", script]).toString()) as { front: string; clicked: string };
}

test("the in-game overlay shows who's in the voice channel, over the game only", async ({}, info) => {
  const ownerLink = await communityServer("overlay");
  const game = makeGame();
  const [alice] = (await devices(info, "Alice")) as [Device];
  await createAccount(alice);
  const { id } = await invoke<{ id: string }>(alice, "create_community", { ownerLink, name: "Game night" });
  const voice = await invoke<string>(alice, "create_community_channel", { communityId: id, name: "Table 1", voice: true, categoryId: null, roles: null });
  await alice.page.evaluate(() => localStorage.setItem("selfchat-overlay", JSON.stringify({ on: true })));
  await alice.page.reload();
  await alice.page.getByRole("button", { name: "Game night" }).first().click();
  await alice.page.locator(`[data-voice-room="${voice}"]`).getByText("Table 1").click();
  await expect(alice.page.getByRole("button", { name: "Leave voice channel" }).first()).toBeVisible();
  await quiet(alice);

  const overlay = () => alice.page.context().pages().find((p) => p.url().endsWith("/overlay.html"));
  expect(overlay()).toBeUndefined();
  run(game, ["front"]);
  await expect.poll(() => !!overlay(), { timeout: 20_000 }).toBe(true);
  const page = overlay()!;
  await expect(page.getByText("Alice")).toBeVisible();
  await expect(page.getByLabel("Sound off")).toBeVisible();

  // Someone starts talking: a ring lands around their picture.
  const ring = page.locator(".border-speaking");
  await expect(ring).toHaveCount(0);
  await invoke(alice, "plugin:event|emit_to", { target: { kind: "AnyLabel", label: "overlay" }, event: "overlay-talking", payload: { me: true, them: false, talking: [] } });
  await expect(ring).toBeVisible();

  // The game stays in front, and a click on the overlay is the game's.
  await page.waitForTimeout(700);
  expect(overGame(info.outputPath("overlay.png"))).toEqual({ front: "Chess-Win64-Shipping", clicked: "Chess-Win64-Shipping" });

  // Leaving takes it away.
  await alice.page.getByRole("button", { name: "Leave voice channel" }).first().click();
  await expect.poll(() => !!overlay(), { timeout: 10_000 }).toBe(false);
});
