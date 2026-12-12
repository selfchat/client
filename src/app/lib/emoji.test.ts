/**
 * The emoji list, search and the emoji you use most. Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { buildEmoji, emojiInfo, exactEmoji, rankUses, searchEmoji, shortName, typingEmoji, withTone } from "./emoji.ts";

const raw = [
  { label: "regional indicator A", hexcode: "1F1E6", emoji: "🇦", version: 0 },
  { label: "face with tears of joy", hexcode: "1F602", emoji: "😂", tags: ["laugh", "lol", "joy"], group: 0, order: 8, version: 0.6 },
  {
    label: "thumbs up",
    hexcode: "1F44D",
    emoji: "👍",
    tags: ["+1", "good", "like"],
    group: 1,
    order: 354,
    version: 0.6,
    skins: [1, 2, 3, 4, 5].map((tone) => ({ emoji: `👍${String.fromCodePoint(0x1f3fa + tone)}`, tone })),
  },
  { label: "light skin tone", hexcode: "1F3FB", emoji: "🏻", group: 2, order: 500, version: 1 },
  { label: "flag: South Africa", hexcode: "1F1FF-1F1E6", emoji: "🇿🇦", tags: ["ZA"], group: 9, order: 4000, version: 2 },
  { label: "far future", hexcode: "1FAFF", emoji: "🫿", group: 0, order: 9, version: 99 },
  { label: "red heart", hexcode: "2764", emoji: "❤️", tags: ["love"], group: 8, order: 1500, version: 0.6 },
];
const list = buildEmoji(raw, { "1F602": "joy", "1F44D": ["+1", "thumbsup"], "1F1FF-1F1E6": "south_africa" });

test("the list keeps real emoji only, in order, with names and groups", () => {
  assert.deepEqual(
    list.map((e) => e.emoji),
    ["😂", "👍", "❤️", "🇿🇦"],
  );
  assert.equal(list[0].group, "people");
  assert.equal(list[1].group, "people");
  assert.equal(list[3].group, "flags");
  assert.equal(shortName(list[1]), ":+1:");
  // No short name: made from its name.
  assert.equal(shortName(list[2]), ":red_heart:");
});

test("skin tones", () => {
  assert.equal(withTone(list[1], 0), "👍");
  assert.equal(withTone(list[1], 3), "👍🏽");
  assert.equal(withTone(list[0], 3), "😂");
});

test("search finds short names first, then names and words", () => {
  assert.deepEqual(
    searchEmoji(list, "thumbs").map((e) => e.emoji),
    ["👍"],
  );
  assert.deepEqual(
    searchEmoji(list, ":joy:").map((e) => e.emoji),
    ["😂"],
  );
  assert.deepEqual(
    searchEmoji(list, "love").map((e) => e.emoji),
    ["❤️"],
  );
  assert.deepEqual(
    searchEmoji(list, "south af").map((e) => e.emoji),
    ["🇿🇦"],
  );
  assert.deepEqual(searchEmoji(list, ""), []);
  const fires = buildEmoji(
    [
      { label: "firefighter", hexcode: "1F9D1-200D-1F692", emoji: "🧑‍🚒", group: 1, order: 1, version: 12 },
      { label: "fire", hexcode: "1F525", emoji: "🔥", group: 5, order: 2, version: 0.6 },
    ],
    { "1F9D1-200D-1F692": "firefighter", "1F525": "fire" },
  );
  assert.deepEqual(
    searchEmoji(fires, "fir").map((e) => e.emoji),
    ["🔥", "🧑‍🚒"],
  );
});

test("an emoji with a tone or the emoji marker is still found", () => {
  assert.equal(emojiInfo(list, "👍🏿")?.label, "thumbs up");
  assert.equal(emojiInfo(list, "❤")?.label, "red heart");
});

test(":name right before the caret", () => {
  assert.deepEqual(typingEmoji("hi :jo", 6), { query: "jo", start: 3 });
  assert.equal(typingEmoji("hi :j", 5), null);
  assert.equal(typingEmoji("12:30", 5), null);
  assert.equal(typingEmoji("hi :joy: x", 10), null);
});

test("emoji used often and lately come first", () => {
  const now = 1_000_000_000_000;
  const day = 24 * 3600_000;
  const ranked = rankUses({ "😂": { n: 10, at: now - 60 * day }, "👍": { n: 3, at: now }, "🔥": { n: 1, at: now - 30 * day } }, now);
  assert.deepEqual(ranked, ["👍", "😂", "🔥"]);
});

test("finishing a short name uses exact names and aliases, never a partial or tag match", () => {
  assert.equal(exactEmoji(list, "joy", 0), "😂");
  assert.equal(exactEmoji(list, "THUMBSUP", 0), "👍");
  assert.equal(exactEmoji(list, "+1", 0), "👍");
  assert.equal(exactEmoji(list, "jo", 0), undefined);
  assert.equal(exactEmoji(list, "lol", 0), undefined);
  assert.equal(exactEmoji(list, "unknown", 0), undefined);
});
