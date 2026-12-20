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
 * Why a key can't be used, or null when it can: any key or keys will do,
 * except the ones for getting around. A key that types still types in a
 * text box (see [`typesText`]).
 */
export function refusal(s: Shortcut): string | null {
  if (s.code === "Escape" || s.code === "Tab" || s.code === "") return "That key is used for getting around. Pick another.";
  return null;
}

/** Whether it's a modifier on its own (Right Ctrl, say), which counts once it's let go with nothing pressed alongside. */
export function aloneModifier(s: Shortcut): boolean {
  return !!modifierOf(s.code);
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

/** Something a keyboard shortcut does. */
export type ShortcutName =
  | "microphone"
  | "sound"
  | "talk"
  | "camera"
  | "hangUp"
  | "launcher"
  | "findCommunity"
  | "direct"
  | "communities"
  | "settings"
  | "addFriend"
  | "newGroup"
  | "findInChat"
  | "jumpToLatest"
  | "details"
  | "bold"
  | "italic"
  | "textLarger"
  | "textSmaller"
  | "textDefault";

export type Shortcuts = Record<ShortcutName, Shortcut | null>;

export interface ShortcutInfo {
  name: ShortcutName;
  /** The same words as its button or menu item. */
  title: string;
  detail: string;
  /** A key you hold down rather than press. */
  hold?: boolean;
}

/** Every shortcut, in groups, as Settings › Keyboard shortcuts lists them. */
export const SHORTCUT_GROUPS: { title: string; items: ShortcutInfo[] }[] = [
  {
    title: "Calls",
    items: [
      { name: "microphone", title: "Mute microphone", detail: "Turns your microphone off, and on again." },
      { name: "sound", title: "Turn off sound", detail: "Silences the call and your microphone, and turns them on again." },
      { name: "talk", title: "Push to talk", detail: "Hold it to talk, when your voice is sent by push to talk.", hold: true },
      { name: "camera", title: "Turn on camera", detail: "Turns your camera on, and off again." },
      { name: "hangUp", title: "End call", detail: "Leaves the call you're in." },
    ],
  },
  {
    title: "Getting around",
    items: [
      { name: "launcher", title: "Jump to…", detail: "Opens the search for a chat, person or channel." },
      { name: "findCommunity", title: "Find a community…", detail: "Opens the search for communities." },
      { name: "direct", title: "Direct messages", detail: "Goes to your direct messages." },
      { name: "communities", title: "Communities", detail: "Goes to your communities." },
      { name: "settings", title: "Settings", detail: "Opens your settings." },
      { name: "addFriend", title: "Add a friend…", detail: "Opens Add a friend." },
      { name: "newGroup", title: "New group…", detail: "Starts a new group." },
    ],
  },
  {
    title: "Chats",
    items: [
      { name: "findInChat", title: "Find in chat", detail: "Searches the chat you're in." },
      { name: "jumpToLatest", title: "Jump to latest", detail: "Goes to the newest message in the chat." },
      { name: "details", title: "Show details", detail: "Shows or hides the chat's details at the side." },
      { name: "bold", title: "Bold", detail: "Makes the words you picked in the message box bold." },
      { name: "italic", title: "Italic", detail: "Makes the words you picked in the message box italic." },
    ],
  },
  {
    title: "Text size",
    items: [
      { name: "textLarger", title: "Larger text", detail: "Makes all text one step larger." },
      { name: "textSmaller", title: "Smaller text", detail: "Makes all text one step smaller." },
      { name: "textDefault", title: "Default text size", detail: "Puts text back to its usual size." },
    ],
  },
];

export const SHORTCUT_NAMES: ShortcutName[] = SHORTCUT_GROUPS.flatMap((g) => g.items.map((i) => i.name));

/**
 * The keys selfchat starts with: Ctrl (⌘ on a Mac) with a letter, as most
 * apps have them. Push to talk, the camera and ending a call have none
 * until you choose one.
 */
export function defaultShortcuts(platform: Platform): Shortcuts {
  const mod = (code: string, more: { shift?: boolean; alt?: boolean } = {}): Shortcut => ({
    code,
    ctrl: platform !== "mac",
    alt: !!more.alt,
    shift: !!more.shift,
    meta: platform === "mac",
  });
  return {
    microphone: mod("KeyM", { shift: true }),
    sound: mod("KeyD", { shift: true }),
    talk: null,
    camera: null,
    hangUp: null,
    launcher: mod("KeyK"),
    findCommunity: mod("KeyK", { shift: true }),
    direct: mod("Digit1"),
    communities: mod("Digit2"),
    settings: mod("Comma"),
    addFriend: mod("KeyN"),
    newGroup: mod("KeyN", { shift: true }),
    findInChat: mod("KeyF"),
    jumpToLatest: mod("KeyJ"),
    details: mod("KeyD", { alt: true }),
    bold: mod("KeyB"),
    italic: mod("KeyI"),
    textLarger: mod("Equal"),
    textSmaller: mod("Minus"),
    textDefault: mod("Digit0"),
  };
}

/** Saved shortcuts over the defaults: a shortcut added since keeps its default. */
export function withDefaults(saved: Partial<Shortcuts> | null, platform: Platform): Shortcuts {
  const all = defaultShortcuts(platform);
  if (!saved) return all;
  for (const name of SHORTCUT_NAMES) {
    if (name in saved) all[name] = saved[name] ?? null;
  }
  // A key does one thing, even when a new default clashes with one you chose.
  for (const name of SHORTCUT_NAMES) {
    if (name in saved) continue;
    if (SHORTCUT_NAMES.some((other) => other !== name && sameShortcut(all[other], all[name]))) all[name] = null;
  }
  return all;
}

/** Sets one shortcut. A key does one thing: whatever else had it loses it. */
export function withShortcut(all: Shortcuts, name: ShortcutName, s: Shortcut | null): Shortcuts {
  const next = { ...all };
  for (const other of SHORTCUT_NAMES) {
    if (sameShortcut(next[other], s)) next[other] = null;
  }
  next[name] = s;
  return next;
}

const ACCELERATOR_KEYS: Record<string, string> = {
  Equal: "=",
  Minus: "-",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backquote: "`",
  Backslash: "\\",
  Space: "Space",
  Enter: "Enter",
  Backspace: "Backspace",
  Delete: "Delete",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
};

/**
 * The shortcut as a menu bar accelerator ("Cmd+Shift+K"), or null when a
 * menu can't have it: a key on its own, which would stop it typing, or a
 * modifier on its own.
 */
export function menuAccelerator(s: Shortcut | null, platform: Platform): string | null {
  if (!s || aloneModifier(s)) return null;
  const fn = /^F\d{1,2}$/.test(s.code);
  if (!s.ctrl && !s.alt && !s.meta && !fn) return null;
  const letter = /^(?:Key|Digit)(.)$/.exec(s.code)?.[1];
  const key = letter ?? (fn ? s.code : ACCELERATOR_KEYS[s.code]);
  if (!key) return null;
  const parts = [s.meta && (platform === "mac" ? "Cmd" : "Super"), s.ctrl && "Ctrl", s.alt && "Alt", s.shift && "Shift"].filter(Boolean);
  return [...parts, key].join("+");
}
