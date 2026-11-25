/**
 * What a group's row and header say while a call is going. Run with
 * `pnpm test:ui` (node --test).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { callRowText, peopleInCall, whoText } from "./group-call.ts";

const member = (identityId: string, name: string) => ({ identityId, name }) as never;
const chat = (people: string[], full = false) => ({
  members: [member("b", "Bob"), member("c", "Carol"), member("d", "Dave"), member("e", "Erin")],
  groupCall: { call: "k", startedAt: 0, people, full },
});

test("names run into a short sentence", () => {
  assert.equal(whoText([]), "");
  assert.equal(whoText(["Bob"]), "Bob");
  assert.equal(whoText(["Bob", "Carol"]), "Bob and Carol");
  assert.equal(whoText(["Bob", "Carol", "Dave"]), "Bob, Carol and 1 more");
  assert.equal(whoText(["Bob", "Carol", "Dave", "Erin"]), "Bob, Carol and 2 more");
});

test("you are left out of who's in the call", () => {
  assert.deepEqual(peopleInCall(chat(["a", "b", "c"]), "a"), { names: ["Bob", "Carol"], ids: ["b", "c"], me: true });
  assert.deepEqual(peopleInCall(chat(["b"]), "a"), { names: ["Bob"], ids: ["b"], me: false });
  assert.deepEqual(peopleInCall({ members: [], groupCall: null }, "a"), { names: [], ids: [], me: false });
});

test("the row says who is in the call", () => {
  assert.equal(callRowText(chat(["b"]), "a"), "Bob is in a call");
  assert.equal(callRowText(chat(["b", "c", "d"]), "a"), "Bob, Carol and 1 more are in a call");
  assert.equal(callRowText(chat(["a"]), "a"), "You're in a call");
  assert.equal(callRowText({ members: [], groupCall: null }, "a"), null);
});
