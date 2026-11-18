/**
 * Away when idle, and notifications for new messages.
 */
import { useEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { create } from "zustand";
import { api } from "./api";
import { useAppState } from "./queries";

/** No typing, clicking or scrolling in the app for this long, while it's in the background. */
const IDLE_AFTER_MS = 10 * 60 * 1000;

const useIdleStore = create<{ idle: boolean }>(() => ({ idle: false }));

export function useIdle() {
  return useIdleStore((s) => s.idle);
}

/** Tracks whether you're at the app, and tells the core. Mount once. */
export function useIdleTracking() {
  useEffect(() => {
    let last = Date.now();
    const setIdle = (idle: boolean) => {
      if (useIdleStore.getState().idle === idle) return;
      useIdleStore.setState({ idle });
      void api.setIdle(idle).catch(() => {});
    };
    const active = () => {
      last = Date.now();
      setIdle(false);
    };
    const events = ["keydown", "mousedown", "mousemove", "wheel", "focus"] as const;
    events.forEach((e) => window.addEventListener(e, active, { passive: true }));
    const timer = setInterval(() => {
      if (!document.hasFocus() && Date.now() - last > IDLE_AFTER_MS) setIdle(true);
    }, 30 * 1000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, active));
      clearInterval(timer);
    };
  }, []);
}

/**
 * Shows a desktop notification for new messages, unless you're looking at
 * that chat or you're on Do not disturb. Mount once.
 */
export function useMessageNotifications(currentChatId: string | null) {
  const settings = useAppState().data?.settings;
  const dnd =
    settings?.status === "doNotDisturb" && (settings.statusUntil == null || settings.statusUntil > Date.now());

  useEffect(() => {
    if (!isTauri()) return;
    let granted = false;
    void isPermissionGranted().then(async (ok) => {
      granted = ok || (await requestPermission()) === "granted";
    });
    return api.onEvent((e) => {
      if (e.kind !== "incoming" || dnd || !granted) return;
      if (document.hasFocus() && currentChatId === e.chatId) return;
      const group = e.chatTitle !== e.author;
      sendNotification({
        title: group ? e.chatTitle : e.author,
        body: group ? `${e.author}: ${e.body}` : e.body,
      });
    });
  }, [dnd, currentChatId]);
}
