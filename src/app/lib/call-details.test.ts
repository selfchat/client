/**
 * Call details read in plain labels, with "Direct" / "Through a relay" from
 * the naming guide, and a microphone that's off says so. Run with
 * `pnpm test:ui` (node --test).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { connectionLine, detailRows } from "./call-details.ts";

const STATS = {
  direct: true,
  remote: "192.168.1.20:51234",
  rttMs: 34,
  mtu: 1452,
  congestionWindowKb: 11,
  networkLost: 2,
  sendKbps: 48,
  receiveKbps: 51.37,
  audioSent: 900,
  audioReceived: 897,
  audioLost: 2,
  audioLate: 1,
  lossPercent: 0.3,
  jitterMs: 1.94,
  bufferMs: 60,
  speakerBufferMs: 20,
  concealed: 3,
  microphoneDb: -23.46,
  speakerDb: -30,
  codec: "Opus 32 kbps, 48 kHz mono, 20 ms",
};

const rows = (s: typeof STATS | Record<string, unknown>) => Object.fromEntries(detailRows(s as never));

test("a direct call shows its address, rates and levels", () => {
  const r = rows(STATS);
  assert.equal(r["Connection"], "Direct · 192.168.1.20:51234");
  assert.equal(r["Round trip"], "34 ms");
  assert.equal(r["Receiving"], "51.4 kbps");
  assert.equal(r["Jitter"], "1.9 ms");
  assert.equal(r["Lost · late"], "2 · 1");
  assert.equal(r["Microphone"], "-23.5 dB");
  assert.equal(r["Buffer"], "60 ms + 20 ms");
  assert.equal(r["Codec"], "Opus 32 kbps, 48 kHz mono, 20 ms");
});

test("a relayed call says so, and a microphone that's off says Off", () => {
  const r = rows({ ...STATS, direct: false, remote: "euc1-1.relay.example", microphoneDb: null, rttMs: null });
  assert.equal(r["Connection"], "Through a relay · euc1-1.relay.example");
  assert.equal(r["Microphone"], "Off");
  assert.equal(r["Round trip"], "–");
});

test("before the path is known it says Connecting", () => {
  assert.equal(rows({ ...STATS, direct: null, remote: null })["Connection"], "Connecting…");
});

test("a group call shows each connection: how it's routed, and its numbers", () => {
  const c = { identity: "b", direct: true, rttMs: 18, sendKbps: 38.04, receiveKbps: 40.26, lossPercent: 0.34 };
  assert.deepEqual(connectionLine(c as never), { route: "Direct · 18 ms", numbers: "38.0 up · 40.3 down kbps · 0.3% lost" });
  assert.equal(connectionLine({ ...c, direct: false, rttMs: null } as never).route, "Through a relay");
  assert.equal(connectionLine({ ...c, direct: null, rttMs: null } as never).route, "Connecting…");
});
