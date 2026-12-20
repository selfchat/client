import assert from "node:assert/strict";
import test from "node:test";
import { MOST, overlayPeople } from "./overlay.ts";

const person = (id: string, you = false) => ({ id, name: id, color: "#ffffff", avatar: null, you, muted: false, deafened: false });
const quiet = { me: false, them: false, talking: [] as string[] };
const names = (r: ReturnType<typeof overlayPeople>) => r.people.map((p) => p.id);

test("everyone shows in the call's order, with who's talking marked", () => {
  const r = overlayPeople({ people: [person("me", true), person("Bob"), person("Carol")], direct: false, onlyTalking: false }, { ...quiet, talking: ["Carol"] });
  assert.deepEqual(names(r), ["me", "Bob", "Carol"]);
  assert.deepEqual(r.people.map((p) => p.talks), [false, false, true]);
});

test("only people talking leaves out the rest", () => {
  const view = { people: [person("me", true), person("Bob"), person("Carol")], direct: false, onlyTalking: true };
  assert.deepEqual(names(overlayPeople(view, { ...quiet, me: true, talking: ["Carol"] })), ["me", "Carol"]);
  assert.deepEqual(overlayPeople(view, quiet), { people: [], more: 0 });
});

test("a call between two says them, not who", () => {
  const r = overlayPeople({ people: [person("me", true), person("Bob")], direct: true, onlyTalking: true }, { ...quiet, them: true });
  assert.deepEqual(names(r), ["Bob"]);
});

test("in a big channel a talker always has a place", () => {
  const people = Array.from({ length: 12 }, (_, i) => person(`P${i}`));
  const r = overlayPeople({ people, direct: false, onlyTalking: false }, { ...quiet, talking: ["P11"] });
  assert.equal(r.people.length, MOST);
  assert.equal(names(r).at(-1), "P11");
  assert.equal(r.more, 4);
});
