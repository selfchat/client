/**
 * When sounds may play: your switches, Do not disturb, muted chats and not
 * twice within a moment. Run with `pnpm test:ui` (node --test).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { MIN_GAP_MS, callEndSound, messageSound, shouldPlay, type SoundSettings } from "./sound-rules.ts";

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

test("a new message plays the message sound, or the mention one", () => {
  assert.equal(messageSound(false), "message");
  assert.equal(messageSound(true), "mention");
});

test("a missed call is quiet on Do not disturb, like a message", () => {
  assert.equal(shouldPlay("missedCall", { now: NOW, settings: base }), true);
  assert.equal(shouldPlay("missedCall", { now: NOW, settings: dnd }), false);
  assert.equal(shouldPlay("missedCall", { now: NOW, settings: { ...base, soundsOff: ["missedCall"] } }), false);
});

test("each way a call ends has its own sound", () => {
  const talking = { state: "active", outgoing: true };
  const ringing = { state: "ringing", outgoing: true };
  assert.equal(callEndSound(talking), "callEnded");
  assert.equal(callEndSound({ ...talking, outgoing: false }), "callEnded");
  assert.equal(callEndSound(talking, "dropped"), "dropped");
  assert.equal(callEndSound(ringing), "noAnswer");
  assert.equal(callEndSound(ringing, "declined"), "declined");
  assert.equal(callEndSound(ringing, "busy"), "declined");
  // Ringing you: declining it yourself, or a caller giving up (a missed call), makes no end sound.
  assert.equal(callEndSound({ state: "ringing", outgoing: false }), null);
  assert.equal(callEndSound({ state: "connecting", outgoing: false }), null);
});
