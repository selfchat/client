import { quietNow } from "./game-detection";
import { channelNotify, prefsOf, shouldNotify } from "../lib/community-prefs";
/**
 * Away when idle, notifications for new messages, and the unread count on
 * the tray and taskbar.
 */
import { useEffect, useRef } from "react";
import { useNavigate } from "@tanstack/react-router";
import { isTauri } from "@tauri-apps/api/core";
import { isPermissionGranted, onAction, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { create } from "zustand";
import { api } from "./api";
import { useQueryClient } from "@tanstack/react-query";
import type { AppState, CoreEvent } from "./bindings";
import { qk, useChats } from "./queries";
import { findChannel, mentionsYou, useCommunities } from "./communities";
import { playSound } from "./sounds";
import { messageSound } from "../lib/sound-rules";
import { plainText } from "../lib/markdown";
import { inFront } from "../lib/in-front";
import { isAndroid } from "../lib/platform";

/**
 * Away after the time chosen in Settings with no keyboard or mouse use
 * anywhere on the computer (where the system can't tell us, no use of
 * selfchat itself while it's in the background), and while the computer is
 * locked. Online again as soon as you're back.
 */
const DEFAULT_AWAY_MIN = 10;

const useIdleStore = create<{ idle: boolean }>(() => ({ idle: false }));

export function useIdle() {
  return useIdleStore((s) => s.idle);
}

/** Tracks whether you're at the app, and tells the core. Mount once. */
export function useIdleTracking() {
  const qc = useQueryClient();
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
    const events = ["keydown", "mousedown", "mousemove", "wheel", "touchstart", "focus"] as const;
    events.forEach((e) => window.addEventListener(e, active, { passive: true }));
    // A phone says nothing else when you come back to the app. Leaving it is
    // noticed outside the web view, whose timers stop (see wake.rs).
    const seen = () => document.visibilityState === "visible" && active();
    document.addEventListener("visibilitychange", seen);
    const check = async () => {
      if (await api.screenLocked().catch(() => false)) return setIdle(true);
      // The settings the app already has; asked for only before they load.
      const state = qc.getQueryData<AppState>(qk.state) ?? (await api.getState().catch(() => null));
      const mins = state?.settings.awayAfterMin ?? DEFAULT_AWAY_MIN;
      if (mins === 0) return setIdle(false);
      const after = mins * 60 * 1000;
      const secs = await api.systemIdleSeconds().catch(() => null);
      if (secs !== null) setIdle(secs * 1000 >= after);
      else if (!inFront() && Date.now() - last > after) setIdle(true);
    };
    const timer = setInterval(() => void check(), 15 * 1000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, active));
      document.removeEventListener("visibilitychange", seen);
      clearInterval(timer);
    };
  }, [qc]);
}

/** Asked once per run; a message never waits on the answer. */
let notifyAllowed: Promise<boolean> | null = null;
export function canNotify() {
  notifyAllowed ??= isPermissionGranted()
    .then(async (ok) => ok || (await requestPermission()) === "granted")
    .catch(() => false);
  return notifyAllowed;
}

/**
 * Clicking a notification opens its chat, bringing selfchat to the front
 * (from the tray too). Windows doesn't report clicks once a notification
 * has moved to the Action Center, so coming back soon after one opens that
 * chat as well.
 */
const OPEN_NOTIFIED_WITHIN_MS = 60 * 1000;

/**
 * New messages: selfchat's own chime, unless you're reading that chat, and
 * a system notification and a flashing taskbar button while the app is in
 * the background. The system
 * notification is silent (Windows makes it so when no sound is named), so
 * the chime is the one sound you hear, whether the app is open, behind
 * other windows or minimised. Nothing on Do not disturb, or for muted chats
 * unless you're @-mentioned. Mount once.
 */
export function useMessageNotifications(currentChatId: string | null) {
  // Refs, so the listener stays subscribed while you switch chats and
  // never misses a message in between. `currentChatId` is the open chat or
  // community channel.
  const chat = useRef(currentChatId);
  chat.current = currentChatId;
  const notified = useRef<{ chatId: string; at: number; open: () => void } | null>(null);
  const navigate = useNavigate();
  const qc = useQueryClient();

  useEffect(() => {
    if (!isTauri()) return;
    const listener = onAction((e) => {
      const { chatId, communityId, channelId } = e.notification?.extra ?? {};
      if (e.actionId !== "tap") return;
      if (typeof communityId === "string" && typeof channelId === "string") {
        notified.current = null;
        void api.showWindow().catch(() => {});
        void navigate({ to: "/communities/$communityId/$channelId", params: { communityId, channelId } });
        return;
      }
      if (typeof chatId !== "string") return;
      notified.current = null;
      void api.showWindow().catch(() => {});
      void navigate({ to: "/direct/$chatId", params: { chatId } });
    });
    return () => void listener.then((l) => l.unregister()).catch(() => {});
  }, [navigate]);

  // Android: tapping a notification the phone showed while the app was
  // closed asks the app to open that chat (see MainActivity.kt).
  useEffect(() => {
    const w = window as unknown as { __selfchatOpenChat?: (chatId: string) => void };
    w.__selfchatOpenChat = (chatId) => void navigate({ to: "/direct/$chatId", params: { chatId } });
    return () => {
      delete w.__selfchatOpenChat;
    };
  }, [navigate]);

  useEffect(() => {
    const onFocus = () => {
      const n = notified.current;
      notified.current = null;
      if (n && Date.now() - n.at < OPEN_NOTIFIED_WITHIN_MS && chat.current !== n.chatId) n.open();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [navigate]);

  useEffect(() => {
    if (!isTauri()) return;
    // Let the notification prompt finish before asking about nearby devices.
    void canNotify().then(() => {
      const shell = (window as Window & { SelfchatAndroid?: { askForLocalNetwork?: () => void } }).SelfchatAndroid;
      shell?.askForLocalNetwork?.();
    });
    return api.onEvent((e) => {
      if (e.kind === "sendFailed") return void playSound("notSent");
      if (e.kind === "communityMessage") return channelMessage(e);
      if (e.kind !== "incoming") return;
      const reading = inFront() && chat.current === e.chatId;
      // Checks Do not disturb, muted chats and your sound settings itself.
      if (e.missedCall) {
        // A missed call has its own sound, and none from a muted chat.
        if (!e.muted) void playSound("missedCall");
      } else if (reading) return void playSound("reading", { muted: e.muted, mention: e.mentionsMe });
      else void playSound(messageSound(e.mentionsMe), { muted: e.muted, mention: e.mentionsMe });
      if (e.muted && !e.mentionsMe) return;
      if (inFront()) return;
      // Android shows these itself, also when the app is closed (see wake.rs).
      if (/Android/.test(navigator.userAgent)) return;
      void (async () => {
        if (quietNow() || (await isDnd())) return;
        // The taskbar button flashes too (the Dock icon bounces on a Mac).
        void api.requestAttention().catch(() => {});
        if (!(await canNotify())) return;
        const group = e.chatTitle !== e.author;
        sendNotification({
          title: group ? e.chatTitle : e.author,
          // Notifications can't show formatting, so its marks go.
          body: group ? `${e.author}: ${plainText(e.body)}` : plainText(e.body),
          extra: { chatId: e.chatId },
        });
        const chatId = e.chatId;
        notified.current = { chatId, at: Date.now(), open: () => void navigate({ to: "/direct/$chatId", params: { chatId } }) };
      })();
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** A new message in a community's channel: its unread count, then the same sound and notification as a chat's. */
  const channelMessage = (e: Extract<CoreEvent, { kind: "communityMessage" }>) => {
    const found = findChannel(e.channel);
    if (!found || found.community.id !== e.communityId) return;
    const { community, channel } = found;
    const me = qc.getQueryData<AppState>(qk.state)?.profile?.identityId;
    const mention = e.mentionsMe || mentionsYou(e.text, community, me);
    useCommunities.getState().received(community.id, channel.id, mention);
    const mode = channelNotify(prefsOf(community.id), channel.id);
    if (!shouldNotify(mode, mention)) return;
    const muted = community.muted || channel.muted;
    const reading = inFront() && chat.current === channel.id;
    if (reading) return void playSound("reading", { muted, mention });
    void playSound(messageSound(mention), { muted, mention });
    if ((muted && !mention) || inFront()) return;
    const author = community.members.find((m) => m.id === e.author)?.name ?? "Someone";
    void (async () => {
      if (quietNow() || (await isDnd())) return;
      void api.requestAttention().catch(() => {});
      if (!(await canNotify())) return;
      sendNotification({
        title: `#${channel.name} · ${community.name}`,
        body: `${author}: ${plainText(e.text)}`,
        // On Android, with selfchat's icon and the phone's settings for messages (Notifications.kt).
        ...(isAndroid ? { icon: "ic_stat_selfchat", channelId: "messages" } : {}),
        extra: { communityId: community.id, channelId: channel.id },
      });
      notified.current = {
        chatId: channel.id,
        at: Date.now(),
        open: () => void navigate({ to: "/communities/$communityId/$channelId", params: { communityId: community.id, channelId: channel.id } }),
      };
    })();
  };
}

/** Keeps the unread count on the tray icon and taskbar up to date. Muted chats and channels don't count. Mount once. */
export function useUnreadBadge() {
  const chats = useChats().data;
  // Community channels count too, unless the community or channel is muted.
  const inCommunities = useCommunities((s) =>
    s.communities.reduce((n, c) => (c.muted ? n : n + Object.values(c.channels).reduce((m, ch) => m + (ch.muted ? 0 : ch.unread), 0)), 0),
  );
  const count = (chats ?? []).reduce((n, c) => n + (c.mutedUntil ? 0 : c.unread), 0) + inCommunities;
  useEffect(() => {
    if (isTauri()) void api.setUnreadBadge(count).catch(() => {});
  }, [count]);
}

export async function isDnd() {
  try {
    const s = (await api.getState()).settings;
    return s.status === "doNotDisturb" && (s.statusUntil == null || s.statusUntil > Date.now());
  } catch {
    return false;
  }
}
