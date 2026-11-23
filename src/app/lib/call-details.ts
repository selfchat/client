/**
 * What Call details shows: the numbers behind a call, in plain labels.
 * Kept apart from the component so `pnpm test:ui` can check it.
 */
import type { CallStats } from "../core/bindings";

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
