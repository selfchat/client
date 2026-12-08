/**
 * Invite expiry and use limits, as Invite people shows them. Run with
 * `pnpm test:ui` (node --test).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { expiresAt, inviteSummary, maxUses, usesText, whenText } from "./invite-limits.ts";

// Wednesday 2 December 2026, 10:00 local time.
const NOW = new Date(2026, 11, 2, 10, 0).getTime();
const at = (d: Date) => Math.floor(d.getTime() / 1000);

test("expiry choices count from now", () => {
  assert.equal(expiresAt("1800", NOW), Math.floor(NOW / 1000) + 1800);
  assert.equal(expiresAt("604800", NOW), Math.floor(NOW / 1000) + 604800);
  assert.equal(expiresAt("never", NOW), null);
});

test("max uses choices", () => {
  assert.equal(maxUses("none"), null);
  assert.equal(maxUses("25"), 25);
});

test("times read the way people say them", () => {
  assert.equal(whenText(at(new Date(2026, 11, 2, 14, 0)), NOW), "today 14:00");
  assert.equal(whenText(at(new Date(2026, 11, 3, 9, 30)), NOW), "tomorrow 09:30");
  assert.equal(whenText(at(new Date(2026, 11, 4, 14, 0)), NOW), "Friday 14:00");
  assert.equal(whenText(at(new Date(2026, 11, 9, 10, 0)), NOW), "9 December 10:00");
});

test("what an invite still allows", () => {
  const friday = at(new Date(2026, 11, 4, 14, 0));
  assert.equal(inviteSummary({ uses: 0, maxUses: 5, expiresAt: friday }, NOW), "Works until Friday 14:00, for 5 more people.");
  assert.equal(inviteSummary({ uses: 4, maxUses: 5, expiresAt: friday }, NOW), "Works until Friday 14:00, for 1 more person.");
  assert.equal(inviteSummary({ uses: 0, maxUses: null, expiresAt: friday }, NOW), "Works until Friday 14:00.");
  assert.equal(inviteSummary({ uses: 2, maxUses: 10, expiresAt: null }, NOW), "Works for 8 more people.");
  assert.equal(inviteSummary({ uses: 0, maxUses: null, expiresAt: null }, NOW), "Works until you turn it off.");
});

test("uses", () => {
  assert.equal(usesText({ uses: 1, maxUses: null }), "1 use");
  assert.equal(usesText({ uses: 3, maxUses: 10 }), "3 of 10 uses");
});
