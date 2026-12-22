import assert from "node:assert/strict";
import test from "node:test";
import { hiddenFrom, onlineIn, onlineInCommunities, withOnlineIn, type OnlinePrivacy } from "./online-in.ts";

const club = { id: "club", name: "Book club", address: "one" };
const garden = { id: "garden", name: "Garden", address: "two" };
const allotment = { id: "allotment", name: "Allotment", address: "two" };
const all = [club, garden, allotment];

test("until it's chosen, communities follow Show when I'm online", () => {
  assert.equal(onlineInCommunities({ onlineTo: "everyone" }), true);
  assert.equal(onlineInCommunities({ onlineTo: "friends" }), false);
  assert.equal(onlineInCommunities({ onlineTo: "friends", onlineInCommunities: true }), true);
  assert.equal(onlineInCommunities({ onlineTo: "everyone", onlineInCommunities: false }), false);
});

test("Nobody hides you everywhere, whatever a community's choice", () => {
  const p: OnlinePrivacy = { onlineTo: "nobody", onlineInCommunities: true, communityOnline: { club: true } };
  assert.equal(onlineIn(p, club, all), false);
  assert.equal(hiddenFrom(p, all, club), "everyone");
});

test("a community's own choice wins, and communities on one server go together", () => {
  let p: OnlinePrivacy = { onlineTo: "everyone" };
  p = { ...p, communityOnline: withOnlineIn(p, garden, all, false) };
  assert.deepEqual(p.communityOnline, { garden: false, allotment: false });
  assert.deepEqual(all.map((c) => onlineIn(p, c, all)), [true, false, false]);
  p = { ...p, communityOnline: withOnlineIn(p, allotment, all, true) };
  assert.deepEqual(p.communityOnline, {}, "back to following the switch");
  // One just joined, on a server you're hidden from.
  assert.equal(onlineIn({ onlineTo: "everyone", communityOnline: { garden: false } }, allotment, all), false);
});

test("your card says where you're hidden", () => {
  const friends: OnlinePrivacy = { onlineTo: "friends" };
  assert.equal(hiddenFrom(friends, all), "communities");
  assert.equal(hiddenFrom(friends, []), null, "no communities to be hidden from");
  assert.equal(hiddenFrom(friends, all, club), "here");
  assert.equal(hiddenFrom({ ...friends, communityOnline: { club: true } }, all), null);
  assert.equal(hiddenFrom({ onlineTo: "everyone" }, all, club), null);
});
