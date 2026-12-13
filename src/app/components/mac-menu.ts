import { useNewTab } from "../core/chat-tabs";
/**
 * The Mac's menu bar: the app menu (About, Settings, Hide, Quit), File,
 * Edit (with copy and paste, which Mac windows need a menu for), View,
 * Window and Help, each item doing what its button in the app does.
 * Windows and Linux have no menu bar; their window has everything.
 */
import { useEffect } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Menu, MenuItem, PredefinedMenuItem, Submenu } from "@tauri-apps/api/menu";
import { getVersion } from "@tauri-apps/api/app";
import { useUi } from "../core/ui-store";
import { communitySettingsHash } from "../lib/community-settings";
import { isMacDesktop } from "../lib/platform";
import { docsUrl } from "../lib/docs";
import { TEXT_SIZES, applyTextSize, textSize } from "../lib/text-size";

/** One step bigger or smaller in Appearance › Text size, or back to Default. */
function stepTextSize(step: -1 | 0 | 1) {
  const sizes = TEXT_SIZES.map((s) => s.value as number);
  const i = sizes.indexOf(textSize());
  const next = step === 0 ? 100 : sizes[Math.min(sizes.length - 1, Math.max(0, i + step))]!;
  applyTextSize(next, true);
}

/** Sets up the menu bar on a Mac. Mount once, inside the app. */
/** Asks the focused message bar to make its selection bold (`**`) or italic (`*`). */
function format(mark: string) {
  document.activeElement?.dispatchEvent(new CustomEvent("selfchat:format", { detail: mark }));
}

export function useMacMenu() {
  const navigate = useNavigate();
  const router = useRouter();
  useEffect(() => {
    if (!isTauri() || !isMacDesktop) return;
    let gone = false;
    let details: MenuItem | null = null;
    const ui = () => useUi.getState();
    const sep = () => PredefinedMenuItem.new({ item: "Separator" });

    (async () => {
      details = await MenuItem.new({
        id: "details",
        text: ui().inspectorOpen ? "Hide details" : "Show details",
        accelerator: "Alt+CmdOrCtrl+D",
        action: () => ui().toggleInspector(),
      });
      const help = docsUrl("");
      const menu = await Menu.new({
        items: [
          await Submenu.new({
            text: "selfchat",
            items: [
              await PredefinedMenuItem.new({
                item: { About: { name: "selfchat", version: await getVersion().catch(() => undefined) } },
                text: "About selfchat",
              }),
              await sep(),
              await MenuItem.new({ text: "Settings…", accelerator: "CmdOrCtrl+,", action: () => void navigate({ to: "/settings" }) }),
              await sep(),
              await PredefinedMenuItem.new({ item: "Services", text: "Services" }),
              await sep(),
              await PredefinedMenuItem.new({ item: "Hide", text: "Hide selfchat" }),
              await PredefinedMenuItem.new({ item: "HideOthers", text: "Hide others" }),
              await PredefinedMenuItem.new({ item: "ShowAll", text: "Show all" }),
              await sep(),
              await PredefinedMenuItem.new({ item: "Quit", text: "Quit selfchat" }),
            ],
          }),
          await Submenu.new({
            text: "File",
            items: [
              await MenuItem.new({ text: "New tab", action: () => useNewTab.getState().setOpen(true) }),
              await MenuItem.new({ text: "Add a friend…", accelerator: "CmdOrCtrl+N", action: () => ui().open("addFriend") }),
              await MenuItem.new({ text: "New group…", accelerator: "Shift+CmdOrCtrl+N", action: () => ui().open("newGroup") }),
              await sep(),
              await MenuItem.new({ text: "Create a community…", action: () => ui().open("createCommunity") }),
              await MenuItem.new({ text: "Join a community…", action: () => ui().open("joinCommunity") }),
              // The community you're looking at, if any.
              await MenuItem.new({
                text: "Community settings",
                action: () => {
                  const id = /^\/communities\/([^/]+)/.exec(router.state.location.pathname)?.[1];
                  if (id) void navigate({ to: "/settings", hash: communitySettingsHash(decodeURIComponent(id)) });
                },
              }),
              await sep(),
              // Closing the window keeps selfchat running, like its close button.
              await PredefinedMenuItem.new({ item: "CloseWindow", text: "Close window" }),
            ],
          }),
          await Submenu.new({
            text: "Edit",
            items: [
              await PredefinedMenuItem.new({ item: "Undo", text: "Undo" }),
              await PredefinedMenuItem.new({ item: "Redo", text: "Redo" }),
              await sep(),
              await PredefinedMenuItem.new({ item: "Cut", text: "Cut" }),
              await PredefinedMenuItem.new({ item: "Copy", text: "Copy" }),
              await PredefinedMenuItem.new({ item: "Paste", text: "Paste" }),
              await PredefinedMenuItem.new({ item: "SelectAll", text: "Select all" }),
              await sep(),
              // The message bar wraps its selection itself (see chat.tsx).
              await MenuItem.new({ text: "Bold", accelerator: "CmdOrCtrl+B", action: () => format("**") }),
              await MenuItem.new({ text: "Italic", accelerator: "CmdOrCtrl+I", action: () => format("*") }),
              await sep(),
              // Both open rather than toggle, so a key press the window also
              // sees can't undo what the menu did.
              await MenuItem.new({ text: "Find in chat", accelerator: "CmdOrCtrl+F", action: () => ui().findInChat() }),
              await MenuItem.new({ text: "Jump to…", accelerator: "CmdOrCtrl+K", action: () => ui().open("launcher") }),
              await MenuItem.new({ text: "Find a community…", accelerator: "Shift+CmdOrCtrl+K", action: () => ui().open("findCommunity") }),
            ],
          }),
          await Submenu.new({
            text: "View",
            items: [
              await MenuItem.new({ text: "Direct messages", accelerator: "CmdOrCtrl+1", action: () => void navigate({ to: "/direct" }) }),
              await MenuItem.new({ text: "Communities", accelerator: "CmdOrCtrl+2", action: () => void navigate({ to: "/communities" }) }),
              await sep(),
              details,
              // Only scrolls down, so the window seeing the same key too is harmless.
              await MenuItem.new({ text: "Jump to latest", accelerator: "CmdOrCtrl+J", action: () => ui().jumpToLatest() }),
              await sep(),
              await MenuItem.new({ text: "Larger text", accelerator: "CmdOrCtrl+=", action: () => stepTextSize(1) }),
              await MenuItem.new({ text: "Smaller text", accelerator: "CmdOrCtrl+-", action: () => stepTextSize(-1) }),
              await MenuItem.new({ text: "Default text size", accelerator: "CmdOrCtrl+0", action: () => stepTextSize(0) }),
              await sep(),
              await PredefinedMenuItem.new({ item: "Fullscreen", text: "Enter full screen" }),
            ],
          }),
          await (async () => {
            const w = await Submenu.new({
              text: "Window",
              items: [
                await PredefinedMenuItem.new({ item: "Minimize", text: "Minimise" }),
                await PredefinedMenuItem.new({ item: "Maximize", text: "Zoom" }),
                await sep(),
                await PredefinedMenuItem.new({ item: "BringAllToFront", text: "Bring all to front" }),
              ],
            });
            await w.setAsWindowsMenuForNSApp();
            return w;
          })(),
          await (async () => {
            const h = await Submenu.new({
              text: "Help",
              items: help ? [await MenuItem.new({ text: "selfchat guides", action: () => void openUrl(help) })] : [],
            });
            await h.setAsHelpMenuForNSApp();
            return h;
          })(),
        ],
      });
      if (!gone) await menu.setAsAppMenu();
    })().catch(() => {
      // The system's own menu stays.
    });

    // "Show details" or "Hide details", whichever the item will do.
    const stop = useUi.subscribe((s, prev) => {
      if (s.inspectorOpen !== prev.inspectorOpen) void details?.setText(s.inspectorOpen ? "Hide details" : "Show details");
    });
    return () => {
      gone = true;
      stop();
    };
  }, [navigate, router]);
}
