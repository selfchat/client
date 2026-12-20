/**
 * When sounds may play: your switches, Do not disturb, muted chats and not
 * twice within a moment. Run with `pnpm test:ui` (node --test).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { MIN_GAP_MS, callEndSound, callSounds, messageSound, shouldPlay, type CallMoment, type SoundSettings } from "./sound-rules.ts";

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
  assert.equal(shouldPlay("ring", { now: NOW, settings: dnd }), false);
  assert.equal(shouldPlay("ring", { now: NOW, settings: { ...dnd, ringOnDnd: true } }), true);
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

const people = (...ids: string[]) => ids.map((identity) => ({ identity }));
const call = (patch: Partial<CallMoment> = {}): CallMoment => ({
  id: "c",
  state: "active",
  outgoing: true,
  microphone: true,
  deafened: false,
  reconnecting: false,
  people: people("bob"),
  ...patch,
});
const direct = { room: () => false, settled: true };
const group = { room: () => true, settled: true };

test("someone starting and stopping a screen share has a sound each", () => {
  const sharing = call({ people: [{ identity: "bob", screen: true }] });
  assert.deepEqual(callSounds(call(), sharing, direct), ["shareStarted"]);
  assert.deepEqual(callSounds(sharing, call(), direct), ["shareStopped"]);
  assert.deepEqual(callSounds(sharing, sharing, direct), []);
  assert.deepEqual(callSounds(sharing, call({ people: [] }), group).includes("shareStopped"), false, "leaving isn't stopping");
});

test("you hear your own screen share start and stop", () => {
  const mine = call({ screen: true });
  assert.deepEqual(callSounds(call(), mine, group), ["shareStarted"]);
  assert.deepEqual(callSounds(mine, call(), group), ["shareStopped"]);
  assert.deepEqual(callSounds(call(), mine, { ...group, settled: false }), ["shareStarted"], "right after joining too");
  assert.deepEqual(callSounds(mine, null, group), ["youLeave"], "leaving ends it with one sound");
});

test("someone already sharing when you join or reconnect isn't news", () => {
  const sharing = call({ people: [{ identity: "bob", screen: true }] });
  assert.deepEqual(callSounds(call(), sharing, { ...group, settled: false }), []);
  assert.deepEqual(callSounds({ ...sharing, reconnecting: true }, call(), group), ["reconnected"]);
});

test("a direct call connects and ends; a group call you join and leave", () => {
  const ringing = call({ state: "ringing", people: [] });
  assert.deepEqual(callSounds(ringing, call(), direct), ["callConnected"]);
  assert.deepEqual(callSounds(ringing, call(), group), ["youJoin"]);
  assert.deepEqual(callSounds(call(), null, direct), ["callEnded"]);
  assert.deepEqual(callSounds(call(), null, group), ["youLeave"]);
  assert.deepEqual(callSounds(call(), null, { ...group, trouble: "dropped" }), ["dropped"]);
  assert.deepEqual(callSounds(ringing, null, group), ["noAnswer"]);
  assert.deepEqual(callSounds(null, call(), group), ["youJoin"], "a voice channel: in at once");
  assert.deepEqual(callSounds(null, ringing, group), []);
  assert.deepEqual(callSounds(call(), call({ id: "d" }), group), ["youLeave", "youJoin"], "switching channels");
});

test("others joining and leaving a group call", () => {
  const one = call();
  const two = call({ people: people("bob", "carol") });
  assert.deepEqual(callSounds(one, two, group), ["join"]);
  assert.deepEqual(callSounds(two, one, group), ["leave"]);
  assert.deepEqual(callSounds(one, call({ people: people("carol") }), group), ["join", "leave"]);
  assert.deepEqual(callSounds(one, one, group), []);
  assert.deepEqual(callSounds(one, two, { ...group, settled: false }), [], "who was already in as you join");
  assert.deepEqual(callSounds(one, two, direct), []);
});

test("with more than 10 people in, comings and goings are quiet", () => {
  const many = (n: number) => call({ people: people(...Array.from({ length: n }, (_, i) => String(i))) });
  assert.deepEqual(callSounds(many(8), many(9), group), ["join"], "10 in, you included");
  assert.deepEqual(callSounds(many(9), many(10), group), []);
  assert.deepEqual(callSounds(many(11), many(10), group), []);
});

test("your microphone and sound click down and up", () => {
  assert.deepEqual(callSounds(call(), call({ microphone: false }), direct), ["mute"]);
  assert.deepEqual(callSounds(call({ microphone: false }), call(), direct), ["unmute"]);
  // Turning sound off takes the microphone with it: one sound.
  assert.deepEqual(callSounds(call(), call({ deafened: true, microphone: false }), direct), ["deafen"]);
  assert.deepEqual(callSounds(call({ deafened: true, microphone: false }), call(), direct), ["undeafen"]);
});

test("reconnecting is quiet, reconnected plays, and giving up is Dropped", () => {
  const lost = call({ reconnecting: true });
  assert.deepEqual(callSounds(call(), lost, direct), []);
  assert.deepEqual(callSounds(lost, call(), direct), ["reconnected"]);
  assert.deepEqual(callSounds(lost, null, { ...direct, trouble: "dropped" }), ["dropped"]);
  assert.deepEqual(callSounds(lost, null, direct), ["callEnded"], "you hung up while it tried");
});

test("each push to talk press has its own tick", () => {
  const lastPlayed = { pttOn: NOW - 100 };
  assert.equal(shouldPlay("pttOn", { now: NOW, settings: base, lastPlayed }), true);
  assert.equal(shouldPlay("pttOn", { now: NOW, settings: { ...base, soundsOff: ["pttOn", "pttOff"] } }), false);
});

test("quiet while playing: messages wait, calls still ring", () => {
  for (const name of ["message", "mention", "missedCall"] as const) assert.equal(shouldPlay(name, { now: NOW, settings: base, quiet: true, mention: true }), false);
  for (const name of ["ring", "mute", "join"] as const) assert.equal(shouldPlay(name, { now: NOW, settings: base, quiet: true }), true);
});
