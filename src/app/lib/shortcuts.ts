/**
 * Keyboard shortcuts for calls: reading them from key presses, matching
 * them, and writing them in each computer's own words. Keys are told apart
 * by where they sit (`KeyboardEvent.code`), so a shortcut works the same on
 * every keyboard layout. Kept apart from the app so `pnpm test:ui` can
 * check it.
 */

export type Platform = "mac" | "windows" | "linux";

export interface Shortcut {
  /** `KeyboardEvent.code`: "KeyM", "F8", "ControlRight". */
  code: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

/** The parts of a `KeyboardEvent` a shortcut looks at. */
export interface KeyPress {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

const MODIFIERS = {
  ControlLeft: "ctrl",
  ControlRight: "ctrl",
  AltLeft: "alt",
  AltRight: "alt",
  ShiftLeft: "shift",
  ShiftRight: "shift",
  MetaLeft: "meta",
  MetaRight: "meta",
} as const;

type Modifier = (typeof MODIFIERS)[keyof typeof MODIFIERS];

const modifierOf = (code: string): Modifier | undefined => MODIFIERS[code as keyof typeof MODIFIERS];

export function platformOf(userAgent: string): Platform {
  if (/Mac|iPhone|iPad/.test(userAgent)) return "mac";
  return /Windows/.test(userAgent) ? "windows" : "linux";
}

/** The shortcut a key press makes. A modifier on its own is a key like any other. */
export function fromEvent(e: KeyPress): Shortcut {
  const own = modifierOf(e.code);
  return {
    code: e.code,
    ctrl: e.ctrlKey && own !== "ctrl",
    alt: e.altKey && own !== "alt",
    shift: e.shiftKey && own !== "shift",
    meta: e.metaKey && own !== "meta",
  };
}

export function sameShortcut(a: Shortcut | null, b: Shortcut | null): boolean {
  return !!a && !!b && a.code === b.code && a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift && a.meta === b.meta;
}

/** Whether a key press is this shortcut, with the same modifiers held. */
export function matches(s: Shortcut, e: KeyPress): boolean {
  return sameShortcut(s, fromEvent(e));
}

/**
 * Whether a key press starts a held shortcut: its key, with the modifiers it
 * needs. Others may be held too, so you can talk while holding Shift.
 */
export function holds(s: Shortcut, e: KeyPress): boolean {
  const now = fromEvent(e);
  return now.code === s.code && (["ctrl", "alt", "shift", "meta"] as const).every((m) => !s[m] || now[m]);
}

/**
 * Whether a key being let go ends a held shortcut: its key, or one of the
 * modifiers it needs.
 */
export function releases(s: Shortcut, e: Pick<KeyPress, "code">): boolean {
  if (e.code === s.code) return true;
  const m = modifierOf(e.code);
  return !!m && s[m];
}

const TYPING = /^(Key[A-Z]|Digit\d|Numpad\w+|Space|Minus|Equal|BracketLeft|BracketRight|Semicolon|Quote|Backquote|Backslash|IntlBackslash|IntlRo|IntlYen|Comma|Period|Slash|Enter|Backspace|Delete|Arrow\w+|Home|End|PageUp|PageDown)$/;

/** Whether pressing it in a text box would type or move the cursor. */
export function typesText(s: Shortcut): boolean {
  return !s.ctrl && !s.alt && !s.meta && TYPING.test(s.code);
}

/**
 * Why a key can't be used, or null when it can. A key you hold to talk may
 * be almost any; a key that switches something needs a modifier (or to be a
 * function key), so typing doesn't set it off.
 */
export function refusal(s: Shortcut, use: "hold" | "press", platform: Platform): string | null {
  if (s.code === "Escape" || s.code === "Tab" || s.code === "") return "That key is used for getting around. Pick another.";
  if (use === "press") {
    if (modifierOf(s.code)) return "Press another key together with it.";
    if (!s.ctrl && !s.alt && !s.meta && !/^F\d{1,2}$/.test(s.code)) {
      return `Use it with ${platform === "mac" ? "⌘, Control or Option" : "Ctrl or Alt"}, or pick a function key.`;
    }
  }
  return null;
}

const NAMES: Record<string, string> = {
  Space: "Space",
  Enter: "Enter",
  Backspace: "Backspace",
  Delete: "Delete",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "Page Up",
  PageDown: "Page Down",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  CapsLock: "Caps Lock",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  Backslash: "\\",
  IntlBackslash: "\\",
  Comma: ",",
  Period: ".",
  Slash: "/",
  ContextMenu: "Menu",
  ScrollLock: "Scroll Lock",
  Pause: "Pause",
  NumLock: "Num Lock",
};

function modifierName(m: Modifier, platform: Platform): string {
  if (m === "ctrl") return platform === "mac" ? "Control" : "Ctrl";
  if (m === "alt") return platform === "mac" ? "Option" : "Alt";
  if (m === "shift") return "Shift";
  return platform === "mac" ? "Command" : platform === "windows" ? "Windows key" : "Super";
}

function keyName(code: string, platform: Platform): string {
  const m = modifierOf(code);
  if (m) return `${code.endsWith("Left") ? "Left" : "Right"} ${modifierName(m, platform)}`;
  if (NAMES[code]) return NAMES[code];
  const letter = /^(?:Key|Digit)(.)$/.exec(code);
  if (letter) return letter[1]!;
  return code.startsWith("Numpad") ? `Numpad ${code.slice(6)}` : code;
}

/** "Ctrl+Shift+M", or "⌃⌥⇧⌘M" on a Mac. */
export function shortcutLabel(s: Shortcut, platform: Platform): string {
  const held = (["ctrl", "alt", "shift", "meta"] as const).filter((m) => s[m]);
  if (platform === "mac") {
    const signs = { ctrl: "⌃", alt: "⌥", shift: "⇧", meta: "⌘" };
    return held.map((m) => signs[m]).join("") + keyName(s.code, platform);
  }
  return [...held.map((m) => modifierName(m, platform)), keyName(s.code, platform)].join("+");
}

/** What each call shortcut is for. */
export type ShortcutName = "microphone" | "sound" | "talk";

export type CallShortcuts = Record<ShortcutName, Shortcut | null>;

/** Ctrl+Shift+M and Ctrl+Shift+D (⌘ on a Mac). Push to talk has no key until you choose one. */
export function defaultShortcuts(platform: Platform): CallShortcuts {
  const mod = (code: string): Shortcut => ({ code, ctrl: platform !== "mac", alt: false, shift: true, meta: platform === "mac" });
  return { microphone: mod("KeyM"), sound: mod("KeyD"), talk: null };
}

/** Sets one shortcut. A key does one thing: whatever else had it loses it. */
export function withShortcut(all: CallShortcuts, name: ShortcutName, s: Shortcut | null): CallShortcuts {
  const next = { ...all };
  for (const other of Object.keys(next) as ShortcutName[]) {
    if (sameShortcut(next[other], s)) next[other] = null;
  }
  next[name] = s;
  return next;
}
