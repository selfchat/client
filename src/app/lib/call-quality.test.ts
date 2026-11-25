/**
 * The unstable connection notice: when it shows, and whose side it names.
 * Run with `pnpm test:ui` (node --test).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { qualityNotice } from "./call-quality.ts";

const NAMES: Record<string, string> = { b: "Bob", c: "Carol", d: "Dave" };
const name = (id: string) => NAMES[id] ?? "Someone";
const person = (identity: string, quality: "good" | "poor" | null, reconnecting = false) => ({ identity, quality, reconnecting });
const direct = { state: "active" as const, group: false, reconnecting: false, quality: "poor" as const, people: [person("b", "poor")] };
const group = (...people: ReturnType<typeof person>[]) => ({ ...direct, group: true, people });

test("between two people it can't say whose side", () => {
  assert.equal(qualityNotice(direct, name), "The connection is unstable");
  assert.equal(qualityNotice({ ...direct, quality: "fair" as never }, name), null);
  assert.equal(qualityNotice({ ...direct, state: "ringing" as never }, name), null);
  assert.equal(qualityNotice({ ...direct, reconnecting: true }, name), null);
});

test("in a group, one bad connection is theirs and all bad is yours", () => {
  assert.equal(qualityNotice(group(person("b", "poor"), person("c", "good")), name), "Bob's connection is unstable");
  assert.equal(qualityNotice(group(person("b", "poor"), person("c", "poor")), name), "Your connection is unstable");
  assert.equal(
    qualityNotice(group(person("b", "poor"), person("c", "poor"), person("d", "good")), name),
    "The connection to Bob and Carol is unstable",
  );
  assert.equal(qualityNotice(group(person("b", "poor")), name), "The connection is unstable");
  assert.equal(qualityNotice(group(person("b", "good"), person("c", "good")), name), null);
});

test("people not heard from yet, or reconnecting, don't count", () => {
  assert.equal(qualityNotice(group(person("b", "poor"), person("c", null)), name), "The connection is unstable");
  assert.equal(qualityNotice(group(person("b", null), person("c", "poor", true)), name), null);
});
