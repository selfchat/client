/**
 * Keyboard shortcuts: matching key presses, refusing keys that would get in the
 * way, and naming them for each computer. Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  SHORTCUT_NAMES,
  defaultShortcuts,
  fromEvent,
  holds,
  matches,
  menuAccelerator,
  platformOf,
  refusal,
  releases,
  sameShortcut,
  shortcutLabel,
  typesText,
  withDefaults,
  withShortcut,
} from "./shortcuts.ts";

const press = (code: string, held: Partial<Record<"ctrlKey" | "altKey" | "shiftKey" | "metaKey", boolean>> = {}) => ({
  code,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...held,
});

test("a shortcut matches its key with the same modifiers, no more and no fewer", () => {
  const mute = defaultShortcuts("windows").microphone!;
  assert.equal(matches(mute, press("KeyM", { ctrlKey: true, shiftKey: true })), true);
  assert.equal(matches(mute, press("KeyM", { ctrlKey: true })), false);
  assert.equal(matches(mute, press("KeyM", { ctrlKey: true, shiftKey: true, altKey: true })), false);
  assert.equal(matches(mute, press("KeyD", { ctrlKey: true, shiftKey: true })), false);
  const mac = defaultShortcuts("mac").microphone!;
  assert.equal(matches(mac, press("KeyM", { metaKey: true, shiftKey: true })), true);
});

test("a modifier on its own can be the push to talk key", () => {
  const talk = fromEvent(press("ControlRight", { ctrlKey: true }));
  assert.equal(talk.ctrl, false);
  assert.equal(matches(talk, press("ControlRight", { ctrlKey: true })), true);
  assert.equal(releases(talk, { code: "ControlRight" }), true);
  assert.equal(releases(talk, { code: "KeyA" }), false);
});

test("letting go of the key or a modifier it needs ends a held shortcut", () => {
  const talk = fromEvent(press("KeyT", { altKey: true }));
  assert.equal(releases(talk, { code: "KeyT" }), true);
  assert.equal(releases(talk, { code: "AltLeft" }), true);
  assert.equal(releases(talk, { code: "ShiftLeft" }), false);
});

test("a held shortcut starts with other modifiers held too, but not without its own", () => {
  const talk = fromEvent(press("KeyT", { altKey: true }));
  assert.equal(holds(talk, press("KeyT", { altKey: true, shiftKey: true })), true);
  assert.equal(holds(talk, press("KeyT")), false);
  assert.equal(holds(talk, press("KeyY", { altKey: true })), false);
});

test("keys that would type are told apart", () => {
  assert.equal(typesText(fromEvent(press("KeyT"))), true);
  assert.equal(typesText(fromEvent(press("Space"))), true);
  assert.equal(typesText(fromEvent(press("KeyT", { shiftKey: true }))), true);
  assert.equal(typesText(fromEvent(press("KeyT", { ctrlKey: true }))), false);
  assert.equal(typesText(fromEvent(press("F8"))), false);
  assert.equal(typesText(fromEvent(press("ControlRight"))), false);
});

test("any key will do for a shortcut, alone or with others, but not the ones for getting around", () => {
  for (const key of [press("KeyM"), press("KeyM", { shiftKey: true }), press("F9"), press("KeyM", { altKey: true }), press("ControlRight"), press("Backquote")]) {
    assert.equal(refusal(fromEvent(key)), null);
  }
  assert.ok(refusal(fromEvent(press("Escape"))));
  assert.ok(refusal(fromEvent(press("Tab"))));
});

test("shortcuts are named in each computer's words", () => {
  assert.equal(shortcutLabel(defaultShortcuts("windows").microphone!, "windows"), "Ctrl+Shift+M");
  assert.equal(shortcutLabel(defaultShortcuts("mac").sound!, "mac"), "⇧⌘D");
  assert.equal(shortcutLabel(fromEvent(press("ControlRight")), "windows"), "Right Ctrl");
  assert.equal(shortcutLabel(fromEvent(press("AltLeft")), "mac"), "Left Option");
  assert.equal(shortcutLabel(fromEvent(press("MetaLeft")), "linux"), "Left Super");
  assert.equal(shortcutLabel(fromEvent(press("Backquote")), "linux"), "`");
  assert.equal(shortcutLabel(fromEvent(press("Numpad0")), "windows"), "Numpad 0");
});

test("each computer is told from its browser", () => {
  assert.equal(platformOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"), "mac");
  assert.equal(platformOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"), "windows");
  assert.equal(platformOf("Mozilla/5.0 (X11; Linux x86_64)"), "linux");
});

test("a key does one thing: choosing it takes it from the other", () => {
  const all = defaultShortcuts("windows");
  const next = withShortcut(all, "talk", all.microphone);
  assert.equal(next.microphone, null);
  assert.deepEqual(next.talk, all.microphone);
  assert.deepEqual(next.sound, all.sound);
  assert.equal(withShortcut(next, "sound", null).sound, null);
});

test("every shortcut has its own key to start with, or none", () => {
  for (const platform of ["windows", "mac", "linux"] as const) {
    const all = defaultShortcuts(platform);
    assert.deepEqual(Object.keys(all).sort(), [...SHORTCUT_NAMES].sort());
    for (const a of SHORTCUT_NAMES) {
      for (const b of SHORTCUT_NAMES) {
        if (a !== b) assert.equal(sameShortcut(all[a], all[b]), false, `${a} and ${b} share a key on ${platform}`);
      }
    }
  }
});

test("saved shortcuts keep what you chose, and new ones start with their default", () => {
  // Saved before every shortcut could be chosen: only the call's three.
  const old = { microphone: { code: "F8", ctrl: false, alt: false, shift: false, meta: false }, sound: null, talk: null };
  const all = withDefaults(old, "windows");
  assert.deepEqual(all.microphone, old.microphone);
  assert.equal(all.sound, null);
  assert.deepEqual(all.launcher, defaultShortcuts("windows").launcher);
  // A default that clashes with a key you chose gives way.
  const clash = withDefaults({ microphone: defaultShortcuts("windows").launcher }, "windows");
  assert.equal(clash.launcher, null);
});

test("a key alone works as a shortcut: no Ctrl needed", () => {
  const j = { code: "KeyJ", ctrl: false, alt: false, shift: false, meta: false };
  assert.equal(refusal(j), null);
  assert.equal(matches(j, press("KeyJ")), true);
  assert.equal(typesText(j), true);
});

test("the Mac menu bar gets an accelerator, except for a key that types", () => {
  assert.equal(menuAccelerator(defaultShortcuts("mac").findCommunity, "mac"), "Cmd+Shift+K");
  assert.equal(menuAccelerator(defaultShortcuts("mac").settings, "mac"), "Cmd+,");
  assert.equal(menuAccelerator(defaultShortcuts("mac").details, "mac"), "Cmd+Alt+D");
  assert.equal(menuAccelerator({ code: "F9", ctrl: false, alt: false, shift: false, meta: false }, "mac"), "F9");
  assert.equal(menuAccelerator({ code: "KeyJ", ctrl: false, alt: false, shift: false, meta: false }, "mac"), null);
  assert.equal(menuAccelerator({ code: "ControlRight", ctrl: false, alt: false, shift: false, meta: false }, "mac"), null);
  assert.equal(menuAccelerator(null, "mac"), null);
});
