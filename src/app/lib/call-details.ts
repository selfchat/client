/**
 * What Call details shows: the numbers behind a call, in plain labels.
 * Kept apart from the component so `pnpm test:ui` can check it.
 */
import type { CallQuality, CallStats, ConnectionStats, IpVersion, NetworkKind, RelayReason } from "../core/bindings";
import type { CodecFamily, ReceiverInfo, SenderInfo } from "./video-codec";

/** "1 frame", "2 frames". */
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const db = (v: number | null) => (v == null ? "Silent" : `${v.toFixed(1)} dB`);

/** What each kind of network is called on screen. */
export const NETWORK_TEXT: Record<NetworkKind, string> = {
  thisDevice: "This computer",
  local: "Local network",
  shared: "Carrier or private network",
  internet: "Internet",
};

export const IP_TEXT: Record<IpVersion, string> = { v4: "IPv4", v6: "IPv6" };

/** Why a connection is relayed, short enough for a row. */
export const RELAY_REASON_SHORT: Record<RelayReason, string> = {
  yourNetworkBlocksUdp: "Your network blocks UDP",
  theirNetworkBlocksUdp: "Their network blocks UDP",
  bothStrictNat: "Both routers are strict",
  yourStrictNat: "Your router is strict",
  theirStrictNat: "Their router is strict",
  stillTrying: "Still trying to go direct",
  unknown: "Not known yet",
};

/** Why a connection with `name` is relayed, in a sentence. */
export function relayReasonText(reason: RelayReason, name: string): string {
  const strict = "gives each connection a different outside address (a strict or carrier-grade NAT, common on mobile data)";
  switch (reason) {
    case "yourNetworkBlocksUdp":
      return "Your network blocks the traffic direct connections need (UDP). A strict firewall, a work network or a VPN can do this.";
    case "theirNetworkBlocksUdp":
      return `${name}'s network blocks the traffic direct connections need (UDP), so the call goes through a relay.`;
    case "bothStrictNat":
      return `Your router and ${name}'s both give each connection a different outside address (a strict or carrier-grade NAT, common on mobile data), so no direct path could be found.`;
    case "yourStrictNat":
      return `Your router ${strict}, so a direct path to ${name} may not be found.`;
    case "theirStrictNat":
      return `${name}'s router ${strict}, so a direct path may not be found.`;
    case "stillTrying":
      return "Both networks allow direct connections. selfchat keeps trying, and switches to direct when it can.";
    case "unknown":
      return `Why isn't known yet. It shows once you and ${name} both have the latest selfchat.`;
  }
}

/** Whether the reason is on your side, so Connection check can say more. */
export const reasonIsYours = (reason: RelayReason) => reason === "yourNetworkBlocksUdp" || reason === "yourStrictNat" || reason === "bothStrictNat";

type Path = Pick<ConnectionStats, "direct" | "relay" | "remote" | "ipVersion" | "localNetwork" | "remoteNetwork" | "relayReason">;

/**
 * The path in rows: which relay, or the address and the network at each end.
 * `address` off leaves the other side's address out.
 */
export function pathRows(c: Path, { address = true, server = false }: { address?: boolean; server?: boolean } = {}): [string, string][] {
  if (c.direct == null) return [];
  if (!c.direct) {
    const rows: [string, string][] = [["Relay", c.relay ?? c.remote ?? "–"]];
    return c.relayReason && !server ? [...rows, ["Why", RELAY_REASON_SHORT[c.relayReason]]] : rows;
  }
  const rows: [string, string][] = [
    ["Your network", c.localNetwork ? NETWORK_TEXT[c.localNetwork] : "–"],
    [server ? "Server's network" : "Their network", c.remoteNetwork ? NETWORK_TEXT[c.remoteNetwork] : "–"],
    ["Internet protocol", c.ipVersion ? IP_TEXT[c.ipVersion] : "–"],
  ];
  // A community server's address is never shown: it's its owner's to share.
  return address && !server ? [...rows, ["Address", c.remote ?? "–"]] : rows;
}

/**
 * How the call travels. In a voice channel everyone's voice goes through
 * the community server, so "direct" there means straight to the server,
 * not to the other people.
 */
export function routeText(direct: boolean | null, { server = false }: { server?: boolean } = {}): string {
  if (direct == null) return "Connecting…";
  if (server) return direct ? "Through the community server" : "Through a relay and the community server";
  return direct ? "Direct" : "Through a relay";
}

const route = (direct: boolean | null, server = false) => routeText(direct, { server });

/** Everything about one person's connection in a group call. */
export function connectionRows(c: ConnectionStats, { server = false }: { server?: boolean } = {}): [string, string][] {
  // In a voice channel everyone's voice comes through the server: show
  // what arrived of theirs, not a connection of their own.
  if (server) {
    return [
      ["Heard", count(c.audioReceived, "packet")],
      ["Lost · late", `${c.audioLost} · ${c.audioLate}`],
      ["Packet loss", `${c.lossPercent.toFixed(1)}%`],
      ["Jitter", `${c.jitterMs.toFixed(1)} ms`],
      ["Buffer", `${c.bufferMs} ms`],
      ["Level", c.speakerDb == null ? "–" : `${c.speakerDb.toFixed(1)} dB`],
    ];
  }
  return [
    ["Route", route(c.direct)],
    ...pathRows(c),
    ["Round trip", c.rttMs == null ? "–" : `${c.rttMs} ms`],
    ["Jitter", `${c.jitterMs.toFixed(1)} ms`],
    ["Packet loss", `${c.lossPercent.toFixed(1)}%`],
    ["Lost · late", `${c.audioLost} · ${c.audioLate}`],
    ["Sending", `${c.sendKbps.toFixed(1)} kbps`],
    ["Receiving", `${c.receiveKbps.toFixed(1)} kbps`],
    ["Network loss", count(c.networkLost, "packet")],
    ["Buffer", `${c.bufferMs} ms`],
    ["Level", c.speakerDb == null ? "–" : `${c.speakerDb.toFixed(1)} dB`],
  ];
}

/**
 * Call details as text, to paste into a bug report. People are numbered,
 * and nobody's name or address is in it.
 */
export function statsText(s: CallStats, { group, server = false }: { group: boolean; server?: boolean }): string {
  const lines = (rows: [string, string][], indent = "") => rows.map(([label, value]) => `${indent}${label}: ${value}`);
  const own = detailRows(s, { server }).filter(([label]) => label !== "Connection");
  const out = [
    "selfchat call details",
    `Call: ${server ? "voice channel" : group ? `group call, ${s.connections.length + 1} people` : "direct call"}`,
    `Quality: ${s.quality ? QUALITY_TEXT[s.quality] : "Checking"}`,
    `Route: ${route(s.direct, server)}`,
    ...(group && !server ? [] : lines(pathRows(s, { address: false, server }))),
    ...lines(own),
    `Bitrate: ${s.bitrateKbps} kbps`,
    "Sample rate: 48 kHz",
    `Encryption: ${server ? "to the community server" : "end-to-end"}`,
  ];
  if (group) {
    s.connections.forEach((c, i) => {
      out.push(`Person ${i + 1}: ${c.quality ? QUALITY_TEXT[c.quality] : server ? "No voice yet" : "Checking"}`);
      out.push(...lines(connectionRows(c, { server }).filter(([label]) => label !== "Address"), "  "));
    });
  }
  return out.join("\n");
}

/** What Call details shows, as [label, value] pairs. */
export function detailRows(s: CallStats, { server = false }: { server?: boolean } = {}): [string, string][] {
  const path = route(s.direct, server);
  return [
    ["Connection", s.remote && !server ? `${path} · ${s.remote}` : path],
    ["Round trip", s.rttMs == null ? "–" : `${s.rttMs} ms`],
    ["Jitter", `${s.jitterMs.toFixed(1)} ms`],
    ["Sending", `${s.sendKbps.toFixed(1)} kbps`],
    ["Receiving", `${s.receiveKbps.toFixed(1)} kbps`],
    ["Packet loss", `${s.lossPercent.toFixed(1)}%`],
    ["Audio packets", `${s.audioSent} sent · ${s.audioReceived} received`],
    ["Lost · late", `${s.audioLost} · ${s.audioLate}`],
    ["Filled in", count(s.concealed, "frame")],
    ["Buffer", `${s.bufferMs} ms + ${s.speakerBufferMs} ms`],
    ["Microphone", db(s.microphoneDb)],
    ["Speaker", db(s.speakerDb)],
    ["Packet size", s.mtu == null ? "–" : `${s.mtu} bytes`],
    ["Window", s.congestionWindowKb == null ? "–" : `${s.congestionWindowKb} KB`],
    ["Network loss", count(s.networkLost, "packet")],
    ["Codec", s.codec],
  ];
}

/** One connection of a group call, in two short pieces: how it's routed, and its numbers. */
export function connectionLine(c: ConnectionStats, { server = false }: { server?: boolean } = {}): { route: string; numbers: string } {
  if (server) {
    const heard = c.audioReceived > 0;
    return {
      route: heard ? "Through the server" : "Hasn't talked yet",
      numbers: heard ? `${c.audioReceived} heard · ${c.lossPercent.toFixed(1)}% lost or late` : "",
    };
  }
  const path = route(c.direct);
  return {
    route: c.rttMs == null ? path : `${path} · ${c.rttMs} ms`,
    numbers: `${c.sendKbps.toFixed(1)} up · ${c.receiveKbps.toFixed(1)} down kbps · ${c.lossPercent.toFixed(1)}% lost`,
  };
}

/** A voice channel's route, short enough for the Connection column. */
const SERVER_ROUTE_SHORT = (direct: boolean | null) => (direct == null ? "Connecting…" : direct ? "Community server" : "Relay, then server");

/** What each quality is called on screen. */
export const QUALITY_TEXT: Record<CallQuality, string> = {
  excellent: "Excellent",
  good: "Good",
  fair: "Fair",
  poor: "Poor",
};

/** Call details' numbers, grouped as the window shows them, short enough for its columns. */
export function detailGroups(s: CallStats, { server = false }: { server?: boolean } = {}): { title: string; rows: [string, string][] }[] {
  const r = Object.fromEntries(detailRows(s, { server }));
  const pick = (...labels: string[]) => labels.map((l) => [l, r[l] ?? "–"] as [string, string]);
  return [
    {
      title: "Connection",
      rows: [["Route", server ? SERVER_ROUTE_SHORT(s.direct) : route(s.direct)], ...pathRows(s, { server }), ...pick("Round trip", "Jitter", "Packet size", "Network loss")],
    },
    {
      title: "Voice",
      rows: [
        ["Quality", s.quality ? QUALITY_TEXT[s.quality] : "Checking"],
        ["Bitrate", `${s.bitrateKbps} kbps`],
        ["Codec", "Opus, 48 kHz"],
        ...pick("Packet loss"),
        ["Lost or late", `${s.audioLost} lost, ${s.audioLate} late`],
        ...pick("Filled in"),
      ],
    },
    {
      title: "Sound",
      rows: [
        ["Microphone level", s.microphoneDb == null ? "Silent" : `${s.microphoneDb.toFixed(1)} dB`],
        ["Speaker level", s.speakerDb == null ? "Silent" : `${s.speakerDb.toFixed(1)} dB`],
        ...pick("Sending", "Receiving"),
        ["Packets", `${s.audioSent} sent, ${s.audioReceived} received`],
        ...pick("Buffer"),
      ],
    },
  ];
}

const CODEC_TEXT: Record<CodecFamily, string> = { av1: "AV1", hevc: "HEVC", vp9: "VP9", h264: "H.264", vp8: "VP8" };

/** One video stream in Call details: yours going out, or someone's coming in. */
export type VideoBox = { title: string; rows: [string, string][] };

/**
 * The numbers of your camera or screen going out. `serverTooOld`: a voice
 * channel's community server doesn't pass on what each app can play, so
 * nobody's app can tell, whatever version it is.
 */
export function sendingRows(v: SenderInfo, serverTooOld = false): [string, string][] {
  const others = serverTooOld ? "This community server needs version 0.7 or later" : "Someone here can't play it, or needs an update";
  return [
    ["Codec", CODEC_TEXT[v.family]],
    ...(v.instead
      ? [[`Why not ${CODEC_TEXT[v.instead.wanted]}`, v.instead.why === "others" ? others : "This device can't send it"] as [string, string]]
      : []),
    ["Encoded", v.hardware ? "Graphics card" : "Software"],
    ["Resolution", `${v.width}×${v.height}`],
    ["Frame rate", `${v.sentFps} of ${v.fps} fps`],
    ["Bitrate", `${v.sentKbps} kbps`],
    ["Dropped", count(v.dropped, "frame")],
    ...(v.motion === undefined ? [] : [["Tuned for", v.motion ? "Motion (a game or a video)" : "Sharp text"] as [string, string]]),
  ];
}

/** The numbers of someone's camera or screen coming in. */
export function receivingRows(v: ReceiverInfo): [string, string][] {
  return [
    ["Codec", v.family ? CODEC_TEXT[v.family] : v.codec],
    ["Resolution", `${v.width}×${v.height}`],
    ["Frame rate", `${v.fps} fps`],
    ["Bitrate", `${v.kbps} kbps`],
    ["Dropped", count(v.dropped, "frame")],
  ];
}

/**
 * Every video stream in the call, yours first, as Call details shows them.
 * `incoming` is keyed "identity:track"; `name` finds whose it is.
 */
export function videoBoxes(
  sending: Partial<Record<"camera" | "screen", SenderInfo>>,
  incoming: [string, ReceiverInfo][],
  name: (identity: string) => string,
  serverTooOld = false,
): VideoBox[] {
  const out: VideoBox[] = [];
  if (sending.camera) out.push({ title: "Your camera", rows: sendingRows(sending.camera, serverTooOld) });
  if (sending.screen) out.push({ title: "Your screen", rows: sendingRows(sending.screen, serverTooOld) });
  for (const [key, v] of incoming) {
    const cut = key.lastIndexOf(":");
    const who = name(key.slice(0, cut));
    out.push({ title: key.slice(cut + 1) === "screen" ? `${who}'s screen` : `${who}'s camera`, rows: receivingRows(v) });
  }
  return out;
}

/** The video streams as text, for copying Call details into a bug report (no names). */
export function videoText(boxes: VideoBox[]): string[] {
  return boxes.flatMap((b, i) => [
    `Video ${i + 1} (${b.title.startsWith("Your ") ? b.title.toLowerCase() : b.title.endsWith("screen") ? "their screen" : "their camera"}):`,
    ...b.rows.map(([label, value]) => `  ${label}: ${value}`),
  ]);
}
