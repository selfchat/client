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
import { PLATFORM, useShortcuts } from "../core/shortcuts";
import { menuAccelerator } from "../lib/shortcuts";
import { runAppShortcut, type AppShortcut } from "./app-shortcuts";

/** Sets up the menu bar on a Mac. Mount once, inside the app. */

export function useMacMenu() {
  const navigate = useNavigate();
  const router = useRouter();
  // The keys come from Settings › Keyboard shortcuts; the menu is made again when they change.
  const keys = useShortcuts((s) => s.keys);
  useEffect(() => {
    if (!isTauri() || !isMacDesktop) return;
    let gone = false;
    let details: MenuItem | null = null;
    const ui = () => useUi.getState();
    const sep = () => PredefinedMenuItem.new({ item: "Separator" });
    /** An item doing what a shortcut does, with your key for it when a menu can have it. */
    const item = (text: string, name: AppShortcut) =>
      MenuItem.new({ text, accelerator: menuAccelerator(keys[name], PLATFORM) ?? undefined, action: () => runAppShortcut(name, navigate, { toggle: false }) });

    (async () => {
      details = await MenuItem.new({
        id: "details",
        text: ui().inspectorOpen ? "Hide details" : "Show details",
        accelerator: menuAccelerator(keys.details, PLATFORM) ?? undefined,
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
              await item("Settings…", "settings"),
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
              await item("Add a friend…", "addFriend"),
              await item("New group…", "newGroup"),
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
              await item("Bold", "bold"),
              await item("Italic", "italic"),
              await sep(),
              // Both open rather than toggle, as menu items do.
              await item("Find in chat", "findInChat"),
              await item("Jump to…", "launcher"),
              await item("Find a community…", "findCommunity"),
            ],
          }),
          await Submenu.new({
            text: "View",
            items: [
              await item("Direct messages", "direct"),
              await item("Communities", "communities"),
              await sep(),
              details,
              await item("Jump to latest", "jumpToLatest"),
              await sep(),
              await item("Larger text", "textLarger"),
              await item("Smaller text", "textSmaller"),
              await item("Default text size", "textDefault"),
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
  }, [navigate, router, keys]);
}
