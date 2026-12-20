/**
 * Your keyboard shortcuts: the keys chosen in Settings › Keyboard shortcuts,
 * kept on this computer. What they do is in `lib/shortcuts.ts`; the call's
 * are heard in `voice.ts`, the rest in `components/app-shortcuts.ts`.
 */
import { create } from "zustand";
import { isTauri } from "@tauri-apps/api/core";
import { isMobileDevice } from "../lib/platform";
import { defaultShortcuts, platformOf, shortcutLabel, withDefaults, withShortcut, type Shortcut, type ShortcutName, type Shortcuts } from "../lib/shortcuts";

export const PLATFORM = platformOf(typeof navigator === "undefined" ? "" : navigator.userAgent);

const KEYS = "selfchat.shortcuts";
/** Where the call's three shortcuts were kept before every shortcut could be chosen. */
const OLD_KEYS = "selfchat.callShortcuts";
const ANYWHERE = "selfchat.talkKeyAnywhere";

/** Computers can hear the talk key while selfchat isn't in front; phones, iPad and the browser preview can't. */
export const CAN_TALK_ANYWHERE = !isMobileDevice && isTauri();

function savedAnywhere(): boolean {
  try {
    return localStorage.getItem(ANYWHERE) !== "false";
  } catch {
    return true;
  }
}

function savedShortcuts(): Shortcuts {
  try {
    const raw = localStorage.getItem(KEYS) ?? localStorage.getItem(OLD_KEYS);
    return withDefaults(raw ? (JSON.parse(raw) as Partial<Shortcuts>) : null, PLATFORM);
  } catch {
    return defaultShortcuts(PLATFORM);
  }
}

function save(keys: Shortcuts) {
  try {
    localStorage.setItem(KEYS, JSON.stringify(keys));
  } catch {
    // Not remembered; it still works until selfchat closes.
  }
}

export const useShortcuts = create<{
  keys: Shortcuts;
  /** A shortcut is being chosen: the keys pressed now do nothing else. */
  capturing: boolean;
  /** The talk key works while selfchat isn't in front, on this computer. */
  anywhere: boolean;
  /** Why the talk key couldn't be made to work anywhere, last time a call tried. */
  anywhereError: string | null;
  set: (name: ShortcutName, s: Shortcut | null) => void;
  /** Every shortcut back to the one selfchat starts with. */
  reset: () => void;
  setCapturing: (on: boolean) => void;
  setAnywhere: (on: boolean) => void;
}>((set) => ({
  keys: savedShortcuts(),
  capturing: false,
  anywhere: savedAnywhere(),
  anywhereError: null,
  setAnywhere: (anywhere) => {
    try {
      localStorage.setItem(ANYWHERE, String(anywhere));
    } catch {
      // Not remembered; it still works until selfchat closes.
    }
    set({ anywhere, anywhereError: null });
  },
  set: (name, s) =>
    set((state) => {
      const keys = withShortcut(state.keys, name, s);
      save(keys);
      return { keys };
    }),
  reset: () => {
    const keys = defaultShortcuts(PLATFORM);
    save(keys);
    set({ keys });
  },
  setCapturing: (capturing) => set({ capturing }),
}));

/** A shortcut's name on this computer ("Ctrl+Shift+M"), or null when it has none. */
export function useShortcutLabel(name: ShortcutName): string | null {
  const s = useShortcuts((x) => x.keys[name]);
  return s ? shortcutLabel(s, PLATFORM) : null;
}

/** Whether keys pressed here type: a text box, not a switch or a slider. */
export function inTextBox(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !["range", "checkbox", "radio", "button"].includes((el as HTMLInputElement).type));
}
