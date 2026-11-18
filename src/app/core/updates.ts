/**
 * Built-in updates. The app checks the public releases feed on start and
 * every few hours; every update is signed and checked against the key built
 * into the app before it installs.
 */
import { useEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { create } from "zustand";
import { errorMessage } from "./errors";

const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

type Phase = "idle" | "checking" | "upToDate" | "available" | "downloading" | "ready" | "error";

interface UpdateState {
  version: string | null;
  phase: Phase;
  update: Update | null;
  progress: number;
  error: string | null;
  lastChecked: number | null;
  dismissed: boolean;
  check: (manual?: boolean) => Promise<void>;
  install: () => Promise<void>;
  dismiss: () => void;
}

export const useUpdates = create<UpdateState>((set, get) => ({
  version: null,
  phase: "idle",
  update: null,
  progress: 0,
  error: null,
  lastChecked: null,
  dismissed: false,

  async check(manual = false) {
    if (!isTauri() || ["checking", "downloading", "ready"].includes(get().phase)) return;
    set({ phase: "checking", error: null });
    try {
      const update = await check();
      set({
        update,
        phase: update ? "available" : "upToDate",
        lastChecked: Date.now(),
        dismissed: manual ? false : get().dismissed,
      });
    } catch (e) {
      // Offline or the feed isn't reachable: say so only when asked.
      set({ phase: manual ? "error" : "idle", error: errorMessage(e), lastChecked: Date.now() });
    }
  },

  async install() {
    const update = get().update;
    if (!update) return;
    set({ phase: "downloading", progress: 0, error: null });
    let total = 0;
    let done = 0;
    try {
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") total = event.data.contentLength ?? 0;
        if (event.event === "Progress") {
          done += event.data.chunkLength;
          set({ progress: total ? Math.min(1, done / total) : 0 });
        }
      });
      set({ phase: "ready", progress: 1 });
      await relaunch();
    } catch (e) {
      set({ phase: "error", error: errorMessage(e) });
    }
  },

  dismiss: () => set({ dismissed: true }),
}));

/** Checks for updates on start and every few hours. Mount once. */
export function useUpdateChecks() {
  useEffect(() => {
    if (!isTauri()) return;
    void getVersion().then((version) => useUpdates.setState({ version }));
    const first = setTimeout(() => void useUpdates.getState().check(), 5_000);
    const every = setInterval(() => void useUpdates.getState().check(), CHECK_EVERY_MS);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, []);
}
