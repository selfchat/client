/**
 * Away when idle, and notifications for new messages.
 */
import { useEffect, useRef } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { create } from "zustand";
import { api } from "./api";
import { playSound } from "./sounds";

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

/** Asked once per run; a message never waits on the answer. */
let notifyAllowed: Promise<boolean> | null = null;
function canNotify() {
  notifyAllowed ??= isPermissionGranted()
    .then(async (ok) => ok || (await requestPermission()) === "granted")
    .catch(() => false);
  return notifyAllowed;
}

/**
 * New messages: selfchat's own chime, unless you're reading that chat, and
 * a system notification while the app is in the background. The system
 * notification is silent (Windows makes it so when no sound is named), so
 * the chime is the one sound you hear, whether the app is open, behind
 * other windows or minimised. Nothing on Do not disturb. Mount once.
 */
export function useMessageNotifications(currentChatId: string | null) {
  // Refs, so the listener stays subscribed while you switch chats and
  // never misses a message in between.
  const chat = useRef(currentChatId);
  chat.current = currentChatId;

  useEffect(() => {
    if (!isTauri()) return;
    void canNotify();
    return api.onEvent((e) => {
      if (e.kind !== "incoming") return;
      const reading = document.hasFocus() && document.visibilityState === "visible" && chat.current === e.chatId;
      if (reading) return;
      // Checks Do not disturb and your sound settings itself.
      void playSound("message");
      if (document.hasFocus()) return;
      void (async () => {
        if (await isDnd()) return;
        if (!(await canNotify())) return;
        const group = e.chatTitle !== e.author;
        sendNotification({
          title: group ? e.chatTitle : e.author,
          body: group ? `${e.author}: ${e.body}` : e.body,
        });
      })();
    });
  }, []);
}

async function isDnd() {
  try {
    const s = (await api.getState()).settings;
    return s.status === "doNotDisturb" && (s.statusUntil == null || s.statusUntil > Date.now());
  } catch {
    return false;
  }
}
