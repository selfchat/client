/**
 * Call shortcuts: matching key presses, refusing keys that would get in the
 * way, and naming them for each computer. Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { defaultShortcuts, fromEvent, holds, matches, platformOf, refusal, releases, shortcutLabel, typesText, withShortcut } from "./shortcuts.ts";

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

test("a switching shortcut needs a modifier or a function key; a held one doesn't", () => {
  assert.equal(refusal(fromEvent(press("KeyM")), "press", "windows"), "Use it with Ctrl or Alt, or pick a function key.");
  assert.match(refusal(fromEvent(press("KeyM", { shiftKey: true })), "press", "mac")!, /⌘/);
  assert.equal(refusal(fromEvent(press("F9")), "press", "linux"), null);
  assert.equal(refusal(fromEvent(press("KeyM", { altKey: true })), "press", "linux"), null);
  assert.ok(refusal(fromEvent(press("ControlLeft")), "press", "windows"));
  assert.equal(refusal(fromEvent(press("KeyV")), "hold", "windows"), null);
  assert.equal(refusal(fromEvent(press("ControlRight")), "hold", "windows"), null);
  assert.ok(refusal(fromEvent(press("Escape")), "hold", "windows"));
  assert.ok(refusal(fromEvent(press("Tab")), "hold", "windows"));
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
