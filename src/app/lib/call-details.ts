/**
 * What Call details shows: the numbers behind a call, in plain labels.
 * Kept apart from the component so `pnpm test:ui` can check it.
 */
import type { CallQuality, CallStats } from "../core/bindings";

const db = (v: number | null) => (v == null ? "Off" : `${v.toFixed(1)} dB`);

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

/** What each quality is called on screen. */
export const QUALITY_TEXT: Record<CallQuality, string> = {
  excellent: "Excellent",
  good: "Good",
  fair: "Fair",
  poor: "Poor",
};

/** Call details' numbers, grouped as the window shows them. */
export function detailGroups(s: CallStats): { title: string; rows: [string, string][] }[] {
  const r = Object.fromEntries(detailRows(s));
  const pick = (...labels: string[]) => labels.map((l) => [l, r[l] ?? "–"] as [string, string]);
  return [
    { title: "Connection", rows: [...pick("Connection", "Round trip", "Jitter", "Packet size", "Window", "Network loss")] },
    { title: "Voice", rows: [["Quality", s.quality ? QUALITY_TEXT[s.quality] : "Checking"], ["Bitrate", `${s.bitrateKbps} kbps`], ...pick("Codec", "Packet loss", "Lost · late", "Filled in")] },
    { title: "Sound", rows: pick("Microphone", "Speaker", "Sending", "Receiving", "Audio packets", "Buffer") },
  ];
}
