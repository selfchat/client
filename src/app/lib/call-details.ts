/**
 * What Call details shows: the numbers behind a call, in plain labels.
 * Kept apart from the component so `pnpm test:ui` can check it.
 */
import type { CallQuality, CallStats, ConnectionStats, IpVersion, NetworkKind } from "../core/bindings";

const db = (v: number | null) => (v == null ? "Off" : `${v.toFixed(1)} dB`);

/** What each kind of network is called on screen. */
export const NETWORK_TEXT: Record<NetworkKind, string> = {
  thisDevice: "This computer",
  local: "Local network",
  shared: "Carrier or private network",
  internet: "Internet",
};

export const IP_TEXT: Record<IpVersion, string> = { v4: "IPv4", v6: "IPv6" };

type Path = Pick<ConnectionStats, "direct" | "relay" | "remote" | "ipVersion" | "localNetwork" | "remoteNetwork">;

/**
 * The path in rows: which relay, or the address and the network at each end.
 * `address` off leaves the other side's address out.
 */
export function pathRows(c: Path, { address = true }: { address?: boolean } = {}): [string, string][] {
  if (c.direct == null) return [];
  if (!c.direct) return [["Relay", c.relay ?? c.remote ?? "–"]];
  const rows: [string, string][] = [
    ["Your network", c.localNetwork ? NETWORK_TEXT[c.localNetwork] : "–"],
    ["Their network", c.remoteNetwork ? NETWORK_TEXT[c.remoteNetwork] : "–"],
    ["Internet protocol", c.ipVersion ? IP_TEXT[c.ipVersion] : "–"],
  ];
  return address ? [...rows, ["Address", c.remote ?? "–"]] : rows;
}

const route = (direct: boolean | null) => (direct == null ? "Connecting…" : direct ? "Direct" : "Through a relay");

/** Everything about one person's connection in a group call. */
export function connectionRows(c: ConnectionStats): [string, string][] {
  return [
    ["Route", route(c.direct)],
    ...pathRows(c),
    ["Round trip", c.rttMs == null ? "–" : `${c.rttMs} ms`],
    ["Jitter", `${c.jitterMs.toFixed(1)} ms`],
    ["Packet loss", `${c.lossPercent.toFixed(1)}%`],
    ["Lost · late", `${c.audioLost} · ${c.audioLate}`],
    ["Sending", `${c.sendKbps.toFixed(1)} kbps`],
    ["Receiving", `${c.receiveKbps.toFixed(1)} kbps`],
    ["Network loss", `${c.networkLost} packets`],
    ["Buffer", `${c.bufferMs} ms`],
    ["Level", c.speakerDb == null ? "–" : `${c.speakerDb.toFixed(1)} dB`],
  ];
}

/**
 * Call details as text, to paste into a bug report. People are numbered,
 * and nobody's name or address is in it.
 */
export function statsText(s: CallStats, { group }: { group: boolean }): string {
  const lines = (rows: [string, string][], indent = "") => rows.map(([label, value]) => `${indent}${label}: ${value}`);
  const own = detailRows(s).filter(([label]) => label !== "Connection");
  const out = [
    "selfchat call details",
    `Call: ${group ? `group call, ${s.connections.length + 1} people` : "direct call"}`,
    `Quality: ${s.quality ? QUALITY_TEXT[s.quality] : "Checking"}`,
    `Route: ${route(s.direct)}`,
    ...(group ? [] : lines(pathRows(s, { address: false }))),
    ...lines(own),
    `Bitrate: ${s.bitrateKbps} kbps`,
    "Sample rate: 48 kHz",
    "Encryption: end-to-end",
  ];
  if (group) {
    s.connections.forEach((c, i) => {
      out.push(`Person ${i + 1}: ${c.quality ? QUALITY_TEXT[c.quality] : "Checking"}`);
      out.push(...lines(connectionRows(c).filter(([label]) => label !== "Address"), "  "));
    });
  }
  return out.join("\n");
}

/** What Call details shows, as [label, value] pairs. */
export function detailRows(s: CallStats): [string, string][] {
  const path = s.direct == null ? "Connecting…" : s.direct ? "Direct" : "Through a relay";
  return [
    ["Connection", s.remote ? `${path} · ${s.remote}` : path],
    ["Round trip", s.rttMs == null ? "–" : `${s.rttMs} ms`],
    ["Jitter", `${s.jitterMs.toFixed(1)} ms`],
    ["Sending", `${s.sendKbps.toFixed(1)} kbps`],
    ["Receiving", `${s.receiveKbps.toFixed(1)} kbps`],
    ["Packet loss", `${s.lossPercent.toFixed(1)}%`],
    ["Audio packets", `${s.audioSent} sent · ${s.audioReceived} received`],
    ["Lost · late", `${s.audioLost} · ${s.audioLate}`],
    ["Filled in", `${s.concealed} frames`],
    ["Buffer", `${s.bufferMs} ms + ${s.speakerBufferMs} ms`],
    ["Microphone", db(s.microphoneDb)],
    ["Speaker", db(s.speakerDb)],
    ["Packet size", s.mtu == null ? "–" : `${s.mtu} bytes`],
    ["Window", s.congestionWindowKb == null ? "–" : `${s.congestionWindowKb} KB`],
    ["Network loss", `${s.networkLost} packets`],
    ["Codec", s.codec],
  ];
}

/** One connection of a group call, in two short pieces: how it's routed, and its numbers. */
export function connectionLine(c: ConnectionStats): { route: string; numbers: string } {
  const path = c.direct == null ? "Connecting…" : c.direct ? "Direct" : "Through a relay";
  return {
    route: c.rttMs == null ? path : `${path} · ${c.rttMs} ms`,
    numbers: `${c.sendKbps.toFixed(1)} up · ${c.receiveKbps.toFixed(1)} down kbps · ${c.lossPercent.toFixed(1)}% lost`,
  };
}

/** What each quality is called on screen. */
export const QUALITY_TEXT: Record<CallQuality, string> = {
  excellent: "Excellent",
  good: "Good",
  fair: "Fair",
  poor: "Poor",
};

/** Call details' numbers, grouped as the window shows them, short enough for its columns. */
export function detailGroups(s: CallStats): { title: string; rows: [string, string][] }[] {
  const r = Object.fromEntries(detailRows(s));
  const pick = (...labels: string[]) => labels.map((l) => [l, r[l] ?? "–"] as [string, string]);
  return [
    {
      title: "Connection",
      rows: [["Route", route(s.direct)], ...pathRows(s), ...pick("Round trip", "Jitter", "Packet size", "Network loss")],
    },
    {
      title: "Voice",
      rows: [
        ["Quality", s.quality ? QUALITY_TEXT[s.quality] : "Checking"],
        ["Bitrate", `${s.bitrateKbps} kbps`],
        ["Codec", "Opus, 48 kHz"],
        ...pick("Packet loss", "Lost · late", "Filled in"),
      ],
    },
    {
      title: "Sound",
      rows: [...pick("Microphone", "Speaker", "Sending", "Receiving"), ["Packets", `${s.audioSent} · ${s.audioReceived}`], ...pick("Buffer")],
    },
  ];
}
