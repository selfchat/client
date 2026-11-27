/**
 * Choosing and opening the camera. Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cameraErrorText, cameraFor, cameraPlatform, camerasIn, videoConstraints } from "./camera.ts";

const list = [
  { kind: "audioinput", deviceId: "mic", label: "Microphone" },
  { kind: "videoinput", deviceId: "a", label: "Desk camera" },
  { kind: "videoinput", deviceId: "b", label: "" },
  { kind: "videoinput", deviceId: "", label: "Hidden" },
];

test("only cameras are listed, numbered until their names are allowed", () => {
  assert.deepEqual(camerasIn(list), [
    { id: "a", name: "Desk camera" },
    { id: "b", name: "Camera 2" },
  ]);
});

test("the chosen camera is found by id, then by name, else the system's", () => {
  const cams = camerasIn(list);
  assert.deepEqual(cameraFor({ camera: "a", cameraName: "Desk camera" }, cams), { id: "a", name: "Desk camera" });
  assert.deepEqual(cameraFor({ camera: "old-id", cameraName: "Desk camera" }, cams), { id: "a", name: "Desk camera" });
  assert.equal(cameraFor({ camera: "gone", cameraName: "Laptop camera" }, cams), null, "unplugged: the system's");
  assert.equal(cameraFor({ camera: null, cameraName: null }, cams), null, "following the system");
});

test("the limits cap what the camera is asked for", () => {
  assert.deepEqual(videoConstraints("a", 720, 30), {
    deviceId: { exact: "a" },
    height: { ideal: 720, max: 720 },
    frameRate: { ideal: 30, max: 30 },
  });
  assert.equal("deviceId" in videoConstraints(null, 360, 15), false, "the system's camera");
  assert.deepEqual(videoConstraints(null, 0, 0), { height: { ideal: 2160 }, frameRate: { ideal: 60 } }, "automatic: the camera's best");
});

test("a refused camera says where to allow it, on each system", () => {
  const refused = { name: "NotAllowedError" };
  assert.match(cameraErrorText(refused, "windows"), /Privacy & security › Camera/);
  assert.match(cameraErrorText(refused, "mac"), /System Settings › Privacy & Security › Camera/);
  assert.match(cameraErrorText(refused, "ios"), /Settings › selfchat/);
  assert.match(cameraErrorText({ name: "NotReadableError" }, "linux"), /Another app/);
  assert.match(cameraErrorText({ name: "NotFoundError" }, "android"), /No camera/);
  assert.equal(cameraErrorText(new Error("x"), "linux"), "Your camera couldn't start.");
});

test("the system is told apart, an iPad included", () => {
  assert.equal(cameraPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", false), "windows");
  assert.equal(cameraPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)", false), "mac");
  assert.equal(cameraPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)", true), "ios");
  assert.equal(cameraPlatform("Mozilla/5.0 (Linux; Android 14)", true), "android");
  assert.equal(cameraPlatform("Mozilla/5.0 (X11; Linux x86_64)", false), "linux");
});
