/**
 * The keyboard shortcuts for getting around, chats and text size: the keys
 * you chose in Settings › Keyboard shortcuts, heard while selfchat is the
 * window in front. The call's own are in `core/voice.ts`. On a Mac the menu
 * bar has these too, with the same keys (`mac-menu.ts`).
 */
import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { isTauri } from "@tauri-apps/api/core";
import { useUi } from "../core/ui-store";
import { PLATFORM, inTextBox, useShortcuts } from "../core/shortcuts";
import { isMacDesktop } from "../lib/platform";
import { matches, menuAccelerator, typesText, type ShortcutName } from "../lib/shortcuts";
import { TEXT_SIZES, applyTextSize, textSize } from "../lib/text-size";

/** The shortcuts heard here, rather than by the call. */
export type AppShortcut = Exclude<ShortcutName, "microphone" | "sound" | "talk" | "camera" | "hangUp">;

const APP_SHORTCUTS: AppShortcut[] = [
  "launcher",
  "findCommunity",
  "direct",
  "communities",
  "settings",
  "addFriend",
  "newGroup",
  "findInChat",
  "jumpToLatest",
  "details",
  "bold",
  "italic",
  "textLarger",
  "textSmaller",
  "textDefault",
];

/** One step bigger or smaller in Appearance › Text size, or back to Default. */
export function stepTextSize(step: -1 | 0 | 1) {
  const sizes = TEXT_SIZES.map((s) => s.value as number);
  const i = sizes.indexOf(textSize());
  const next = step === 0 ? 100 : sizes[Math.min(sizes.length - 1, Math.max(0, i + step))]!;
  applyTextSize(next, true);
}

/** Asks the focused message bar to make its selection bold (`**`) or italic (`*`). */
export function format(mark: string) {
  document.activeElement?.dispatchEvent(new CustomEvent("selfchat:format", { detail: mark }));
}

type Navigate = ReturnType<typeof useNavigate>;

/**
 * Does what a shortcut is for. `toggle`: Jump to and Find a community close
 * again when they're open, as the key does; the Mac's menu only opens them.
 */
export function runAppShortcut(name: AppShortcut, navigate: Navigate, { toggle = true }: { toggle?: boolean } = {}) {
  const ui = useUi.getState();
  switch (name) {
    case "launcher":
    case "findCommunity":
      if (toggle && ui.dialog === name) ui.close();
      else ui.open(name);
      return;
    case "direct":
      return void navigate({ to: "/direct" });
    case "communities":
      return void navigate({ to: "/communities" });
    case "settings":
      return void navigate({ to: "/settings" });
    case "addFriend":
    case "newGroup":
      return ui.open(name);
    case "findInChat":
      return ui.findInChat();
    case "jumpToLatest":
      return ui.jumpToLatest();
    case "details":
      return ui.toggleInspector();
    case "bold":
      return format("**");
    case "italic":
      return format("*");
    case "textLarger":
      return stepTextSize(1);
    case "textSmaller":
      return stepTextSize(-1);
    case "textDefault":
      return stepTextSize(0);
  }
}

/** On a Mac the menu bar hears a shortcut it has; the window leaves those to it. */
const MENU_HEARS = isTauri() && isMacDesktop;

/** Listens for the shortcuts. Mount once, inside the app. */
export function useAppShortcuts() {
  const navigate = useNavigate();
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || useShortcuts.getState().capturing) return;
      const keys = useShortcuts.getState().keys;
      const name = APP_SHORTCUTS.find((n) => {
        const key = keys[n];
        return key && matches(key, e);
      });
      if (!name) return;
      const key = keys[name]!;
      // A key that types is left to the text box you're typing in.
      if (typesText(key) && inTextBox(e.target)) return;
      if (MENU_HEARS && menuAccelerator(key, PLATFORM)) return;
      e.preventDefault();
      // Holding a key down repeats only the text size.
      if (e.repeat && !name.startsWith("text")) return;
      runAppShortcut(name, navigate);
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [navigate]);
}
