import assert from "node:assert/strict";
import test from "node:test";
import { deviceDetails } from "./device.ts";

test("device names fall back to the platform without repeating it", () => {
  for (const [platform, title] of Object.entries({
    android: "Android phone", windows: "Windows PC", macos: "Mac", linux: "Linux PC", ios: "iPhone or iPad",
  })) {
    assert.deepEqual(deviceDetails({ name: "Another device", platform, version: null }), { title, kind: title, detail: "" });
  }
  assert.equal(deviceDetails({ name: "", platform: null, version: null }).title, "Another device");
  assert.equal(deviceDetails({ name: "Alice's phone", platform: "android", version: "0.29.3" }).detail, "Android phone · selfchat 0.29.3");
});
