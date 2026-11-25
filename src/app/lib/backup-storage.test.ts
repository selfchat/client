/**
 * Backup storage choices: provider endpoints and "When to back up". Run with
 * `pnpm test:ui` (node --test).
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  EMPTY_FORM,
  formLocation,
  formReady,
  keepOptions,
  provider,
  scheduleFor,
  scheduleSummary,
  storageTitle,
  timeMinute,
  timeText,
  whenOf,
  WHEN_OPTIONS,
} from "./backup-storage.ts";

test("presets fill the endpoint from the region or account ID", () => {
  assert.equal(provider("backblazeB2").endpoint("us-west-004"), "https://s3.us-west-004.backblazeb2.com");
  assert.equal(provider("amazonS3").endpoint(" eu-west-1 "), "https://s3.eu-west-1.amazonaws.com");
  assert.equal(provider("cloudflareR2").endpoint("abc123"), "https://abc123.r2.cloudflarestorage.com");
  assert.equal(provider("wasabi").endpoint("eu-central-1"), "https://s3.eu-central-1.wasabisys.com");
  assert.equal(provider("custom").endpoint("http://192.168.1.10:9000"), "http://192.168.1.10:9000");
});

test("half-typed or odd places give no endpoint", () => {
  assert.equal(provider("amazonS3").endpoint(""), "");
  assert.equal(provider("amazonS3").endpoint("evil.example.com/"), "");
});

test("the form becomes a location once enough is typed", () => {
  const f = { ...EMPTY_FORM, provider: "cloudflareR2" as const, place: "abc123", bucket: " chats ", accessKey: "a", secretKey: "b" };
  assert.deepEqual(formLocation(f), {
    provider: "cloudflareR2",
    endpoint: "https://abc123.r2.cloudflarestorage.com",
    region: "auto",
    bucket: "chats",
    folder: "",
  });
  assert.equal(formReady(f), true);
  assert.equal(formReady({ ...f, secretKey: " " }), false);
  assert.equal(formReady({ ...f, place: "" }), false);
});

test("titles name the provider or the server", () => {
  const at = { provider: "backblazeB2" as const, endpoint: "https://s3.us-west-004.backblazeb2.com", region: "us-west-004", bucket: "chats", folder: "" };
  assert.equal(storageTitle(at), "Backblaze B2 · chats");
  assert.equal(
    storageTitle({ ...at, provider: "custom", endpoint: "http://nas.local:9000/s3", folder: "selfchat" }),
    "nas.local:9000 · chats/selfchat",
  );
});

test("every choice makes a schedule that reads back as that choice", () => {
  for (const { value } of WHEN_OPTIONS) {
    assert.equal(whenOf(scheduleFor(value, { every: "manual" })), value);
  }
});

test("the time and day picked before are kept", () => {
  const weekly = scheduleFor("weekly", { every: "day", minute: 600 });
  assert.deepEqual(weekly, { every: "week", weekday: 0, minute: 600 });
  assert.deepEqual(scheduleFor("daily", { every: "week", weekday: 4, minute: 75 }), { every: "day", minute: 75 });
  assert.equal(scheduleSummary({ every: "week", weekday: 4, minute: 75 }), "Every Friday at 01:15");
});

test("times go to a time field and back", () => {
  assert.equal(timeText(0), "00:00");
  assert.equal(timeText(1439), "23:59");
  assert.equal(timeMinute("23:59"), 1439);
  assert.equal(timeMinute(""), null);
  assert.equal(timeMinute("24:00"), null);
});

test("keep counts days when kept in sync, and shows any number saved", () => {
  assert.equal(keepOptions(7, { every: "sync", minutes: 15 })[2]!.label, "7 days");
  assert.deepEqual(
    keepOptions(10, { every: "manual" }).map((o) => o.value),
    [1, 3, 7, 10, 14, 30, 90],
  );
});
