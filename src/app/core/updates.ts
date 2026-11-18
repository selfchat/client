/**
 * Automatic updates.
 *
 * - Checks the signed release feed on start and every 30 minutes.
 * - Downloads a new version in the background straight away.
 * - Installs it and restarts at a quiet moment: the window is in the
 *   background, or nobody has typed or clicked for two minutes, and no
 *   message is half-typed. "Restart now" does it immediately.
 *
 * Every update is signed; the app checks the signature against the key
 * built into it before installing.
 */
import { useEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { create } from "zustand";
import { errorMessage } from "./errors";

const CHECK_EVERY_MS = 30 * 60 * 1000;
/** No typing or clicking for this long counts as a quiet moment. */
const IDLE_MS = 2 * 60 * 1000;
/** In the background this long also counts. */
const AWAY_MS = 30 * 1000;
/** How often to look for a quiet moment once an update is ready. */
const QUIET_CHECK_MS = 10 * 1000;

type Phase = "idle" | "checking" | "upToDate" | "downloading" | "ready" | "installing" | "error";

interface UpdateState {
  version: string | null;
  phase: Phase;
  /** The version being downloaded or ready to install. */
  next: string | null;
  progress: number;
  error: string | null;
  lastChecked: number | null;
  check: (manual?: boolean) => Promise<void>;
  installNow: () => Promise<void>;
}

let pending: Update | null = null;

export const useUpdates = create<UpdateState>((set, get) => ({
  version: null,
  phase: "idle",
  next: null,
  progress: 0,
  error: null,
  lastChecked: null,

  async check(manual = false) {
    if (!isTauri() || ["checking", "downloading", "ready", "installing"].includes(get().phase)) return;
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
    if (!update) {
      set({ phase: "upToDate" });
      return;
    }
    // Download in the background right away.
    set({ phase: "downloading", next: update.version, progress: 0 });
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
      set({ phase: "ready", progress: 1 });
    } catch (e) {
      set({ phase: "error", error: errorMessage(e) });
    }
  },

  async installNow() {
    if (!pending || get().phase !== "ready") return;
    set({ phase: "installing" });
    try {
      // On Windows this closes the app, runs the installer and reopens it.
      await pending.install();
      // macOS and Linux continue here: start the new version.
      await relaunch();
    } catch (e) {
      set({ phase: "error", error: errorMessage(e) });
    }
  },
}));

/** True when restarting now wouldn't interrupt anyone. */
function isQuiet(lastInput: number, hiddenSince: number | null) {
  const now = Date.now();
  const typing = Array.from(document.querySelectorAll("textarea, input")).some(
    (el) => (el as HTMLTextAreaElement | HTMLInputElement).value.trim().length > 0 && document.activeElement === el,
  );
  if (typing) return false;
  const away = hiddenSince !== null && now - hiddenSince > AWAY_MS;
  return away || now - lastInput > IDLE_MS;
}

/** Checks, downloads and installs updates. Mount once. */
export function useAutoUpdates() {
  useEffect(() => {
    if (!isTauri()) return;
    void getVersion().then((version) => useUpdates.setState({ version }));

    let lastInput = Date.now();
    let hiddenSince: number | null = document.hasFocus() ? null : Date.now();
    const onInput = () => (lastInput = Date.now());
    const onBlur = () => (hiddenSince = Date.now());
    const onFocus = () => {
      hiddenSince = null;
      lastInput = Date.now();
    };
    const inputs = ["keydown", "mousedown", "wheel"] as const;
    inputs.forEach((e) => window.addEventListener(e, onInput, { passive: true }));
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);

    const first = setTimeout(() => void useUpdates.getState().check(), 5_000);
    const every = setInterval(() => void useUpdates.getState().check(), CHECK_EVERY_MS);
    const quiet = setInterval(() => {
      const s = useUpdates.getState();
      if (s.phase === "ready" && isQuiet(lastInput, hiddenSince)) void s.installNow();
    }, QUIET_CHECK_MS);

    return () => {
      inputs.forEach((e) => window.removeEventListener(e, onInput));
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      clearTimeout(first);
      clearInterval(every);
      clearInterval(quiet);
    };
  }, []);
}
