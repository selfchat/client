/**
 * Automatic updates:
 *
 * - When the app opens, it checks first. If there's an update, it installs
 *   it behind an "Updating selfchat" screen and opens on the new version.
 * - While you use it, it checks every 30 minutes, then downloads and
 *   installs updates in the background with no installer window. When one
 *   is ready, "Restart to update" appears in the titlebar; nothing
 *   restarts until you click it.
 * - macOS and Linux install while the app runs, so restarting just opens
 *   the new version. Windows can't replace a running app, so the silent
 *   installer runs during the restart and reopens the app.
 *
 * Every update is signed; the app checks the signature against the key
 * built into it before installing.
 */
import { useEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { commands } from "./bindings";
import { create } from "zustand";
import { errorMessage } from "./errors";
import { isMobileDevice } from "../lib/platform";

const CHECK_EVERY_MS = 30 * 60 * 1000;
/** An update counts as "at launch" if found this soon after the app opens. */
const LAUNCH_WINDOW_MS = 15 * 1000;

type Phase = "idle" | "checking" | "upToDate" | "downloading" | "ready" | "installing" | "error";

interface UpdateState {
  version: string | null;
  phase: Phase;
  /** The version being downloaded or ready to install. */
  next: string | null;
  progress: number;
  error: string | null;
  lastChecked: number | null;
  /** The update found when the app opened, installing before it's used. */
  atLaunch: boolean;
  check: (manual?: boolean, atLaunch?: boolean) => Promise<void>;
  installNow: () => Promise<void>;
}

let pending: Update | null = null;
/** Already installed, waiting for a restart (macOS and Linux). */
let installed = false;

/** Windows has to install during the restart; the others install right away. */
const INSTALL_ON_RESTART = typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

export const useUpdates = create<UpdateState>((set, get) => ({
  version: null,
  phase: "idle",
  next: null,
  progress: 0,
  error: null,
  lastChecked: null,
  atLaunch: false,

  async check(manual = false, atLaunch = false) {
    if (!isTauri() || import.meta.env.DEV ||["checking", "downloading", "ready", "installing"].includes(get().phase)) return;
    set({ phase: "checking", error: null });
    let update: Update | null;
    try {
      update = await check();
    } catch (e) {
      // Offline or the feed isn't reachable: say so only when asked.
      set({ phase: manual ? "error" : "idle", error: errorMessage(e), lastChecked: Date.now() });
      return;
    }
    set({ lastChecked: Date.now() });
    // A slow check at launch shouldn't take over the window once it's in use.
    atLaunch = atLaunch && performance.now() < LAUNCH_WINDOW_MS;
    if (!update) {
      set({ phase: "upToDate" });
      return;
    }
    // Download in the background right away.
    set({ phase: "downloading", next: update.version, progress: 0, atLaunch });
    let total = 0;
    let done = 0;
    try {
      await update.download((event) => {
        if (event.event === "Started") total = event.data.contentLength ?? 0;
        if (event.event === "Progress") {
          done += event.data.chunkLength;
          set({ progress: total ? Math.min(1, done / total) : 0 });
        }
      });
      pending = update;
      // Install now, quietly, so the restart is just a restart.
      if (!INSTALL_ON_RESTART && !atLaunch) {
        await update.install();
        installed = true;
      }
      set({ phase: "ready", progress: 1 });
      // Found when the app opened: install now, before it's in use.
      if (atLaunch) await get().installNow();
    } catch (e) {
      set({ phase: "error", error: errorMessage(e), atLaunch: false });
    }
  },

  async installNow() {
    if (!pending || get().phase !== "ready") return;
    const asked = !get().atLaunch;
    set({ phase: "installing" });
    try {
      // You asked for it: the new version opens its window, even if this
      // one started hidden with the computer.
      if (asked) await commands.showAfterUpdate().catch(() => {});
      // On Windows this closes the app, installs silently and reopens it.
      if (!installed) await pending.install();
      // macOS and Linux continue here: start the new version.
      await relaunch();
    } catch (e) {
      set({ phase: "error", error: errorMessage(e), atLaunch: false });
    }
  },
}));

/** Checks when the app opens and every 30 minutes. Mount once. */
export function useAutoUpdates() {
  useEffect(() => {
    if (!isTauri()) return;
    void getVersion().then((version) => useUpdates.setState({ version }));
    // iPad and phones don't update themselves. Nor do dev builds: their
    // installer would replace the installed app on this computer.
    if (isMobileDevice || import.meta.env.DEV) return;
    void useUpdates.getState().check(false, true);
    const every = setInterval(() => void useUpdates.getState().check(), CHECK_EVERY_MS);
    return () => clearInterval(every);
  }, []);
}
