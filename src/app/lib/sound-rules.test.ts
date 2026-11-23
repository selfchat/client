/**
 * When sounds may play: your switches, Do not disturb, muted chats and not
 * twice within a moment. Run with `pnpm test:ui` (node --test).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { MIN_GAP_MS, messageSound, shouldPlay, type SoundSettings } from "./sound-rules.ts";

const NOW = 1_800_000_000_000;
const base: SoundSettings = {
  status: "online",
  statusUntil: null,
  soundMessages: true,
  soundSent: false,
  soundsOff: ["reading"],
  ringOnDnd: false,
};
const dnd: SoundSettings = { ...base, status: "doNotDisturb" };

test("your switches turn sounds off", () => {
  assert.equal(shouldPlay("message", { now: NOW, settings: base }), true);
  assert.equal(shouldPlay("message", { now: NOW, settings: { ...base, soundMessages: false } }), false);
  // A chat's own sound follows the New message switch.
  assert.equal(shouldPlay("bell", { now: NOW, settings: { ...base, soundMessages: false } }), false);
  assert.equal(shouldPlay("sent", { now: NOW, settings: base }), false);
  assert.equal(shouldPlay("sent", { now: NOW, settings: { ...base, soundSent: true } }), true);
  assert.equal(shouldPlay("reading", { now: NOW, settings: base }), false, "off until you turn it on");
  assert.equal(shouldPlay("callEnded", { now: NOW, settings: { ...base, soundsOff: ["callEnded"] } }), false);
});

test("Do not disturb silences messages and ringing, not the call you're in", () => {
  assert.equal(shouldPlay("message", { now: NOW, settings: dnd }), false);
  assert.equal(shouldPlay("mention", { now: NOW, settings: dnd }), false);
  assert.equal(shouldPlay("ringChime", { now: NOW, settings: dnd }), false);
  assert.equal(shouldPlay("ringChime", { now: NOW, settings: { ...dnd, ringOnDnd: true } }), true);
  assert.equal(shouldPlay("ringback", { now: NOW, settings: dnd }), true);
  assert.equal(shouldPlay("callEnded", { now: NOW, settings: dnd }), true);
  // Do not disturb that has ended doesn't count.
  assert.equal(shouldPlay("message", { now: NOW, settings: { ...dnd, statusUntil: NOW - 1 } }), true);
});

test("a muted chat is quiet unless you're mentioned", () => {
  assert.equal(shouldPlay("message", { now: NOW, settings: base, muted: true }), false);
  assert.equal(shouldPlay("mention", { now: NOW, settings: base, muted: true, mention: true }), true);
});

test("the same sound doesn't play twice within a moment", () => {
  const lastPlayed = { message: NOW - 100 };
  assert.equal(shouldPlay("message", { now: NOW, settings: base, lastPlayed }), false);
  assert.equal(shouldPlay("message", { now: NOW + MIN_GAP_MS, settings: base, lastPlayed }), true);
  assert.equal(shouldPlay("mention", { now: NOW, settings: base, lastPlayed }), true, "a different sound may");
});

test("a new message picks a mention's sound, the chat's own, or the chime", () => {
  assert.equal(messageSound(null, false), "message");
  assert.equal(messageSound("bell", false), "bell");
  assert.equal(messageSound("bell", true), "mention");
  assert.equal(messageSound("notASound", false), "message");
});
