/**
 * Call details read in plain labels, with "Direct" / "Through a relay" from
 * the naming guide, and a microphone that's off says so. Run with
 * `pnpm test:ui` (node --test).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { connectionLine, connectionRows, detailGroups, detailRows, pathRows, reasonIsYours, relayReasonText, routeText, statsText, videoBoxes, videoText } from "./call-details.ts";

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

test("a relayed call says so, and a microphone that's off says Silent", () => {
  const r = rows({ ...STATS, direct: false, remote: "euc1-1.relay.example", microphoneDb: null, rttMs: null });
  assert.equal(r["Connection"], "Through a relay · euc1-1.relay.example");
  assert.equal(r["Microphone"], "Silent");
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

test("in a voice channel each person shows what arrived of their voice", () => {
  const c = { identity: "b", direct: null, rttMs: 30, audioReceived: 250, audioLost: 2, audioLate: 1, lossPercent: 1.2, jitterMs: 4, bufferMs: 60, speakerDb: -22.5 };
  assert.deepEqual(connectionLine(c as never, { server: true }), { route: "Through the server", numbers: "250 heard · 1.2% lost or late" });
  assert.deepEqual(connectionLine({ ...c, audioReceived: 0 } as never, { server: true }), { route: "Hasn't talked yet", numbers: "" });
  const rows = Object.fromEntries(connectionRows(c as never, { server: true }));
  assert.equal(rows["Lost · late"], "2 · 1");
  assert.equal(rows["Route"], undefined, "no connection of theirs to show");
});

const PATH = {
  direct: true,
  relay: null,
  remote: "203.0.113.9:4000",
  ipVersion: "v4" as const,
  localNetwork: "local" as const,
  remoteNetwork: "internet" as const,
  relayReason: null,
};

test("the path names the relay, or the networks and the address", () => {
  assert.deepEqual(pathRows(PATH), [
    ["Your network", "Local network"],
    ["Their network", "Internet"],
    ["Internet protocol", "IPv4"],
    ["Address", "203.0.113.9:4000"],
  ]);
  const relayed = { ...PATH, direct: false, relay: "relay.example", ipVersion: null, localNetwork: null, remoteNetwork: null };
  assert.deepEqual(pathRows(relayed), [["Relay", "relay.example"]]);
  assert.deepEqual(pathRows({ ...PATH, direct: null }), []);
  const groups = detailGroups({ ...STATS, ...PATH, connections: [] } as never);
  assert.ok(groups[0]!.rows.some(([label, value]) => label === "Their network" && value === "Internet"));
});

test("copied call details have the numbers, and nobody's name or address", () => {
  const connection = {
    ...PATH,
    identity: "id-of-bob",
    rttMs: 18,
    jitterMs: 2,
    lossPercent: 0.3,
    audioLost: 1,
    audioLate: 0,
    sendKbps: 40,
    receiveKbps: 41,
    networkLost: 0,
    bufferMs: 40,
    speakerDb: -30,
    quality: "good" as const,
  };
  const stats = { ...STATS, ...PATH, quality: "good", bitrateKbps: 64, connections: [connection] };
  const one = statsText(stats as never, { group: false });
  assert.match(one, /^selfchat call details\nCall: direct call\nQuality: Good\nRoute: Direct\nYour network: Local network/);
  assert.match(one, /Round trip: 34 ms/);
  assert.match(one, /Encryption: end-to-end/);
  const relayed = { ...connection, direct: false, relay: "relay.example", remote: "relay.example" };
  const group = statsText({ ...stats, remote: null, connections: [connection, relayed] } as never, { group: true });
  assert.match(group, /group call, 3 people/);
  assert.match(group, /Person 2: Good\n  Route: Through a relay\n  Relay: relay\.example/);
  for (const text of [one, group]) assert.doesNotMatch(text, /203\.0\.113|id-of-bob/);
});

test("a voice channel goes through its community server, whose address isn't shown", () => {
  const stats = { ...STATS, ...PATH, quality: "good", bitrateKbps: 32, connections: [] };
  assert.equal(routeText(true, { server: true }), "Through the community server");
  assert.equal(routeText(false, { server: true }), "Through a relay and the community server");
  assert.deepEqual(pathRows(PATH, { server: true }), [
    ["Your network", "Local network"],
    ["Server's network", "Internet"],
    ["Internet protocol", "IPv4"],
  ]);
  const groups = detailGroups(stats as never, { server: true });
  assert.ok(groups[0]!.rows.some(([label, value]) => label === "Route" && value === "Community server"));
  assert.ok(!groups.flatMap((g) => g.rows).some(([, value]) => value.includes("203.0.113")));
  const text = statsText(stats as never, { group: true, server: true });
  assert.match(text, /Call: voice channel\nQuality: Good\nRoute: Through the community server/);
  assert.match(text, /Encryption: to the community server/);
  assert.doesNotMatch(text, /203\.0\.113|192\.168|end-to-end/);
});

test("a relayed connection says why", () => {
  const relayed = { ...PATH, direct: false, relay: "relay.example", ipVersion: null, localNetwork: null, remoteNetwork: null, relayReason: "theirNetworkBlocksUdp" as const };
  assert.deepEqual(pathRows(relayed), [
    ["Relay", "relay.example"],
    ["Why", "Their network blocks UDP"],
  ]);
  assert.match(relayReasonText("theirNetworkBlocksUdp", "Bob"), /^Bob's network blocks/);
  assert.match(relayReasonText("bothStrictNat", "Bob"), /Your router and Bob's/);
  assert.ok(reasonIsYours("yourNetworkBlocksUdp"));
  assert.ok(!reasonIsYours("theirStrictNat"));
  // Copied as text, it says why without naming anyone.
  const text = statsText({ ...STATS, ...relayed, connections: [] } as never, { group: false });
  assert.match(text, /Why: Their network blocks UDP/);
  assert.ok(!text.includes("Bob"));
});

test("video in Call details: yours first, then everyone's, named", () => {
  const mine = { codec: "av01.0.08M.08", family: "av1", hardware: true, width: 1920, height: 1080, fps: 30, bitrate: 3_000_000, sentFps: 29, sentKbps: 2800, dropped: 2, struggling: false } as const;
  const theirs = { codec: "avc1.640028", family: "h264", width: 1280, height: 720, fps: 30, kbps: 1500, dropped: 0 } as const;
  const boxes = videoBoxes({ screen: mine }, [["bob-id:camera", theirs]], (id) => (id === "bob-id" ? "Bob" : "Someone"));
  assert.deepEqual(
    boxes.map((b) => b.title),
    ["Your screen", "Bob's camera"],
  );
  assert.deepEqual(boxes[0]!.rows.slice(0, 4), [
    ["Codec", "AV1"],
    ["Encoded", "Graphics card"],
    ["Resolution", "1920×1080"],
    ["Frame rate", "29 of 30 fps"],
  ]);
  assert.deepEqual(boxes[1]!.rows[0], ["Codec", "H.264"]);
  // Copied text names nobody.
  const text = videoText(boxes).join("\n");
  assert.ok(!text.includes("Bob"), text);
  assert.ok(text.includes("Video 2 (their camera):"), text);
});

test("your video says why it isn't in the codec you'd expect", () => {
  const base = { codec: "avc1.640028", family: "h264", hardware: true, width: 1920, height: 1080, fps: 30, bitrate: 3_000_000, sentFps: 29, sentKbps: 2800, dropped: 0, struggling: false } as const;
  const rows = (why?: "others" | "device", serverTooOld = false) =>
    videoBoxes({ screen: { ...base, ...(why ? { instead: { wanted: "av1", why } } : {}) } }, [], () => "", serverTooOld)[0]!.rows;
  assert.deepEqual(rows("others")[1], ["Why not AV1", "Someone here can't play it, or needs an update"]);
  assert.deepEqual(rows("device")[1], ["Why not AV1", "This device can't send it"]);
  assert.deepEqual(rows("others", true)[1], ["Why not AV1", "This community server needs version 0.7 or later"]);
  assert.deepEqual(rows("device", true)[1], ["Why not AV1", "This device can't send it"]);
  assert.deepEqual(rows()[1], ["Encoded", "Graphics card"]);
});

test("your shared screen says what it's tuned for; a camera doesn't", () => {
  const base = { codec: "av01.0.08M.08", family: "av1", hardware: true, width: 1920, height: 1080, fps: 30, bitrate: 3_000_000, sentFps: 29, sentKbps: 2800, dropped: 0, struggling: false } as const;
  const [screen, camera] = videoBoxes({ screen: { ...base, motion: true }, camera: base }, [], () => "Someone").reverse();
  assert.deepEqual(screen!.rows.at(-1), ["Tuned for", "Motion (a game or a video)"]);
  assert.ok(!camera!.rows.some(([label]) => label === "Tuned for"));
  assert.deepEqual(videoBoxes({ screen: { ...base, motion: false } }, [], () => "")[0]!.rows.at(-1), ["Tuned for", "Sharp text"]);
});
