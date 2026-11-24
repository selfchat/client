/**
 * The last minute of a call's numbers, for the graphs in Call details.
 * Sampled once a second while a call is live (`useCallSampling`), so the
 * graphs already have history when you open them.
 */
import { useEffect } from "react";
import { create } from "zustand";
import { api, type CallStats } from "../core/api";

/** How many seconds the graphs show. */
export const HISTORY_SECONDS = 60;

export interface CallSample {
  /** When it was taken (ms). */
  at: number;
  stats: CallStats;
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
        samples: [...s.samples, { at: now, stats }].filter((x) => now - x.at <= HISTORY_SECONDS * 1000),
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
