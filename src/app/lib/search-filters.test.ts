/**
 * Filters typed into a search box. Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { completeFilter, findPerson, parseDay, parseSearch, removeFilter, typingFilter } from "./search-filters.ts";

const people = [
  { identityId: "a", name: "Alice" },
  { identityId: "b", name: "Bob Smith" },
];
const now = new Date(2026, 11, 8, 15, 30);
const day = (y: number, m: number, d: number) => new Date(y, m - 1, d).getTime();

test("words without filters stay as they are", () => {
  const p = parseSearch("lunch on friday", people, now);
  assert.equal(p.words, "lunch on friday");
  assert.equal(p.filtered, false);
});

test("from and mentions find people by name", () => {
  const p = parseSearch('from:ali lunch mentions:"Bob Smith"', people, now);
  assert.equal(p.words, "lunch");
  assert.equal(p.filter.from, "a");
  assert.equal(p.filter.mentions, "b");
  assert.equal(findPerson("@bob", people)?.identityId, "b");
});

test("a filter that names nobody stays a word", () => {
  const p = parseSearch("from:carol hi http://example.com", people, now);
  assert.equal(p.words, "from:carol hi http://example.com");
  assert.equal(p.filter.from, null);
  assert.equal(p.filtered, false);
});

test("has takes plain words", () => {
  assert.equal(parseSearch("has:picture", people, now).filter.has, "image");
  assert.equal(parseSearch("has:links", people, now).filter.has, "link");
  assert.equal(parseSearch("has:cake", people, now).words, "has:cake");
});

test("dates", () => {
  assert.equal(parseDay("today", now), day(2026, 12, 8));
  assert.equal(parseDay("yesterday", now), day(2026, 12, 7));
  assert.equal(parseDay("2026-2-30", now), null);
  const during = parseSearch("during:2026-12-01", people, now).filter;
  assert.equal(during.after, day(2026, 12, 1));
  assert.equal(during.before, day(2026, 12, 2));
  assert.equal(parseSearch("after:yesterday", people, now).filter.after, day(2026, 12, 8));
  assert.equal(parseSearch("before:today", people, now).filter.before, day(2026, 12, 8));
});

test("suggestions complete the filter being typed", () => {
  assert.deepEqual(typingFilter("hi from:al"), { key: "from", value: "al", start: 3 });
  assert.equal(typingFilter("hi from:al "), null);
  assert.equal(completeFilter("hi from:al", "from", "Alice"), "hi from:Alice ");
  assert.equal(completeFilter("hi from:", "from", "Bob Smith"), 'hi from:"Bob Smith" ');
  assert.equal(completeFilter("hi ", "has", ""), "hi has:");
});

test("chips name what each filter found, and can be removed", () => {
  const p = parseSearch("from:ali has:links trip", people, now);
  assert.deepEqual(
    p.used.map((u) => [u.key, u.value]),
    [
      ["from", "Alice"],
      ["has", "A link"],
    ],
  );
  assert.equal(removeFilter("from:ali has:links trip", p.used[0].raw), "has:links trip");
});

test("in: names a channel, only where there are channels", () => {
  const channels = [
    { id: "c1", name: "general" },
    { id: "c2", name: "recommendations" },
  ];
  const p = parseSearch("in:#rec trip", people, now, channels);
  assert.equal(p.channel, "c2");
  assert.equal(p.words, "trip");
  assert.deepEqual(p.used.map((u) => [u.key, u.value]), [["in", "#recommendations"]]);
  assert.equal(parseSearch("in:general", people, now).channel, null, "a chat has no channels");
  assert.equal(parseSearch("in:nowhere", people, now, channels).words, "in:nowhere");
  assert.equal(completeFilter("hi in:gen", "in", "general"), "hi in:general ");
});
