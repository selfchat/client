/**
 * The hint for a microphone that's another app's processed output. Run with
 * `pnpm test:ui` (node --test).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { looksProcessed, micInUse } from "./mic-hint.ts";

test("devices that are another app's output are spotted by their names", () => {
  const processed = [
    "Virtual microphone",
    "CABLE Output",
    "Noise cancelling source",
    "Noise-suppression input",
    "Voice changer",
    "Broadcast microphone",
    "Stereo Mix",
    "Aggregate Device",
    "Monitor of Built-in Audio",
  ];
  for (const name of processed) assert.equal(looksProcessed(name), true, name);
  for (const name of ["Headset microphone", "Webcam microphone", "Built-in microphone", "USB Audio Device", null]) {
    assert.equal(looksProcessed(name), false, String(name));
  }
});

test("the microphone in use is the picked one, or the system's", () => {
  const d = { microphones: [{ id: "a", name: "Headset" }], microphone: "a" as string | null, systemMicrophone: "Webcam" };
  assert.equal(micInUse(d), "Headset");
  assert.equal(micInUse({ ...d, microphone: null }), "Webcam");
  assert.equal(micInUse({ ...d, microphone: "gone" }), "Webcam", "picked but unplugged: the system's");
});
