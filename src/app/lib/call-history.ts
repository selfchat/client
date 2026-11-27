/**
 * The last minute of a call's numbers, for the graphs in Call details.
 * Sampled once a second while a call is live (`useCallSampling`), so the
 * graphs already have history when you open them.
 */
import { useEffect } from "react";
import { create } from "zustand";
import { api, type CallStats } from "../core/api";
import { useMyVideo, videoHub } from "../core/video";

/** How many seconds the graphs show. */
export const HISTORY_SECONDS = 60;

export interface CallSample {
  /** When it was taken (ms). */
  at: number;
  stats: CallStats;
  /** All video together: yours going out, and everyone's coming in. */
  video: { sendKbps: number; sendFps: number; receiveKbps: number; receiveFps: number };
}

/** All the video going out and coming in right now. */
function videoNow(): CallSample["video"] {
  const mine = Object.values(useMyVideo.getState().sending);
  const theirs = [...videoHub.rates.values()];
  const sum = <T,>(list: T[], f: (x: T) => number) => list.reduce((n, x) => n + f(x), 0);
  return {
    sendKbps: sum(mine, (v) => v?.sentKbps ?? 0),
    sendFps: sum(mine, (v) => v?.sentFps ?? 0),
    receiveKbps: sum(theirs, (v) => v.kbps),
    receiveFps: sum(theirs, (v) => v.fps),
  };
}

export const useCallHistory = create<{ callId: string | null; samples: CallSample[] }>(() => ({ callId: null, samples: [] }));

/** Takes a sample every second while `callId` is live. Mount once. */
export function useCallSampling(callId: string | null) {
  useEffect(() => {
    if (!callId) return;
    if (useCallHistory.getState().callId !== callId) useCallHistory.setState({ callId, samples: [] });
    let stop = false;
    const take = async () => {
      const stats = await api.callStats().catch(() => null);
      if (stop || !stats) return;
      const now = Date.now();
      useCallHistory.setState((s) => ({
        samples: [...s.samples, { at: now, stats, video: videoNow() }].filter((x) => now - x.at <= HISTORY_SECONDS * 1000),
      }));
    };
    void take();
    const t = setInterval(() => void take(), 1000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [callId]);
}

/** The newest sample, or null before the first one. */
export function useLatestCallStats(): CallStats | null {
  return useCallHistory((s) => s.samples[s.samples.length - 1]?.stats ?? null);
}
