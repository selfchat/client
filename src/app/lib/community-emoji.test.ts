import assert from "node:assert/strict";
import test from "node:test";
import { emojiNameFrom, validEmojiName, withCommunityEmoji } from "./community-emoji.ts";

test("names follow the protocol's rules", () => {
  assert.ok(validEmojiName("party_parrot"));
  assert.ok(!validEmojiName("a"));
  assert.ok(!validEmojiName("Party"));
  assert.ok(!validEmojiName("a".repeat(33)));
});

test("a name comes from the picture's file name, and isn't one already taken", () => {
  assert.equal(emojiNameFrom("Party Parrot.gif"), "party_parrot");
  assert.equal(emojiNameFrom("x.png"), "emojix");
  assert.equal(emojiNameFrom("tea.png", ["tea"]), "tea_2");
  assert.equal(emojiNameFrom("tea.png", ["tea", "tea_2"]), "tea_3");
  assert.ok(validEmojiName(emojiNameFrom("💥.png")));
});

test(":name: becomes the emoji, and unknown names stay text", () => {
  const tea = { name: "teatime" };
  assert.deepEqual(withCommunityEmoji("time for :teatime: now", [tea]), ["time for ", tea, " now"]);
  assert.deepEqual(withCommunityEmoji(":teatime::teatime:", [tea]), [tea, tea]);
  assert.deepEqual(withCommunityEmoji("10:30 and :nope:", [tea]), ["10:30 and :nope:"]);
});
