import { menuPanel, LinkRow, SettingsNote, settingsDetail, settingsMenuItem } from "./settings-ui";
import { elapsedClock } from "../lib/clock";
import { useMenuPosition } from "@selfchat/ui";
/**
 * Calls on screen: the bar under the title bar while a call rings or runs,
 * the ringtone and notification for a call ringing this device, and the
 * call records in a chat.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronDown, ChevronUp, HeadphoneOff, Headphones, Mic, MicOff, Minimize, Settings, Phone, PhoneIncoming, PhoneMissed, PhoneOff, PhoneOutgoing, Users, Video, VideoOff } from "@selfchat/ui/icons";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { sendNotification } from "@tauri-apps/plugin-notification";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { Avatar, Button, GroupAvatar, Kbd, Spinner, arrive, cn, collapse, fade, popDown, popUp, useFocusTrap } from "@selfchat/ui";
import {
  api,
  errorMessage,
  type CallDevice,
  type CallDeviceKind,
  type CallDevices,
  type CallInfo,
  type ChatSummary,
  type InputMode,
  type Message,
} from "../core/api";
import { useCall, useChats, useContacts, useProfile } from "../core/queries";
import { androidShell } from "../lib/android-shell";
import { isAndroid, isMobileDevice } from "../lib/platform";
import { useCallHistory, useCallSampling } from "../lib/call-history";
import { canNotify, isDnd } from "../core/presence";
import { QUALITY_TEXT } from "../lib/call-details";
import { peopleInCall, whoText } from "../lib/group-call";
import { useCallShownAt } from "../core/call-places";
import { callSounds, type CallTrouble } from "../lib/sound-rules";
import { NOTICE_AFTER_MS, NOTICE_GONE_AFTER_MS, qualityNotice } from "../lib/call-quality";
import { looksProcessed, micInUse } from "../lib/mic-hint";
import { findChannel, inVoiceChannel } from "../core/communities";
import { GameActivityDialog } from "./game-activity";
import { CallDoing, CallNotices, useGoToCall } from "./call-dock";
import { useCallKeys, useVoiceSettings } from "../core/voice";
import { useShortcutLabel } from "../core/shortcuts";
import { CallVolume, LevelMeter } from "./audio-controls";
import { SelfView } from "./camera";
import { useInFront } from "../lib/in-front";
import { useGameDetection } from "../core/game-detection";
import { useOverlay } from "../core/overlay";
import { setCamera, useCallVideo, videoHub } from "../core/video";
import { CAMERAS_TOO_OLD, CAN_SHARE_SCREEN, ScreenPicker, ShareControl } from "./share-screen";
import type { VideoTrackName } from "../lib/video-frame";
import { CAN_DO_VIDEO, VideoHub } from "../lib/video-codec";
import { processingOff, processingOn } from "./voice-settings";
import { playLoop, playSound, startRinging, type LoopHandle } from "../core/sounds";

/** A short note about a call that ended before it showed, like "Bob can't take a call right now." */
const useNotice = create<{ text: string | null; set: (text: string | null) => void }>((set) => ({
  text: null,
  set: (text) => set({ text }),
}));

const NOTICE_FOR_MS = 6000;

/** Calls the friend in a direct chat, or everyone in a group. Problems show in the corner. */
export async function startCall(chatId: string, video = false) {
  useNotice.getState().set(null);
  try {
    await api.startCall(chatId);
    // A video call: your camera starts once they answer.
    if (video) await setCamera(true);
  } catch (e) {
    useNotice.getState().set(errorMessage(e));
  }
}

/** Joins the call going on in a group. Problems (it's over, or full) show in the corner. */
export async function joinCall(chatId: string) {
  useNotice.getState().set(null);
  try {
    await api.joinCall(chatId);
  } catch (e) {
    useNotice.getState().set(errorMessage(e));
  }
}

export async function attempt(action: () => Promise<void>) {
  try {
    await action();
  } catch (e) {
    useNotice.getState().set(errorMessage(e));
  }
}

/** "3:07", "1:02:03" past an hour, "2d 3h" past a day. */
export const callClock = elapsedClock;

/** The bar for the call on this device, or a note about one that couldn't start. Mount once. */
export function CallBar() {
  const call = useCall().data ?? null;
  const notice = useNotice((s) => s.text);
  const clear = useNotice((s) => s.set);
  const find = useCallPeople(call?.chatId);
  useAnswerFromNotification();
  useIncomingRing(call, call && !call.outgoing && call.group ? find(call.friendId)?.name : undefined);
  useCallSounds(call);
  useCallKeys(call);
  useCallSampling(call?.state === "active" ? call.id : null);
  useCallVideo(call);
  useGameDetection(call);
  useOverlay(call);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => clear(null), NOTICE_FOR_MS);
    return () => clearTimeout(t);
  }, [notice, clear]);

  const voice = !!call && inVoiceChannel(call);
  const bar = useCallBar(call);
  return (
    <>
    {CAN_SHARE_SCREEN && call && <ScreenPicker />}
    {voice && <GameActivityDialog />}
    <AnimatePresence initial={false}>
      {call && bar ? (
        <motion.div key={call.id} {...collapse} className="overflow-hidden">
          <CallPanel call={call} />
        </motion.div>
      ) : notice && !call ? (
        <motion.div key="notice" {...collapse} className="overflow-hidden">
          <div role="status" className="mx-2 mb-2 flex items-center gap-3 rounded-xl border border-line bg-pane px-4 py-2">
            <PhoneOff className="size-4 text-muted" />
            <p className="flex-1 text-[13px]">{notice}</p>
            <Button size="sm" variant="ghost" onClick={() => clear(null)}>
              OK
            </Button>
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
    </>
  );
}

/** What went wrong with the call's controls last, for a voice channel's corner. */
export function useCallNotice() {
  return { text: useNotice((s) => s.text), clear: () => useNotice.getState().set(null) };
}

/** Who's talking, and your microphone's level, a few times a second while the call is live. */
export function useCallLevels(live: boolean) {
  return useQuery({ queryKey: ["call-levels"], queryFn: () => api.callLevels(), enabled: live, refetchInterval: live ? 150 : false }).data;
}

/** How long the call's controls are off screen before the bar shows them: not while a page opens. */
const BAR_AFTER_MS = 300;

/** Whether the bar shows: a call ringing you, or the call's controls nowhere else on screen. */
function useCallBar(call: CallInfo | null): boolean {
  const corner = useCallShownAt("corner");
  const view = useCallShownAt("view");
  const away = !!call && !corner && !view;
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!away) return setLate(false);
    const t = setTimeout(() => setLate(true), BAR_AFTER_MS);
    return () => clearTimeout(t);
  }, [away]);
  if (!call) return false;
  return (call.state === "ringing" && !call.outgoing) || (away && late);
}

/**
 * The bar across the top: a call ringing you, to answer or decline. Once
 * you're in, the call is in its chat or voice channel (call-stage.tsx) and
 * its controls are in the corner (call-dock.tsx); only where neither is on
 * screen, as in another chat on a phone, the bar has them.
 */
function CallPanel({ call }: { call: CallInfo }) {
  const go = useGoToCall(call);
  const find = useCallPeople(call.chatId);
  const chat = useChats().data?.find((c) => c.id === call.chatId);
  const ringingMe = !call.outgoing && call.state === "ringing";
  const caller = find(call.friendId);
  return (
    <div className="relative mx-2 mb-2 overflow-hidden rounded-2xl border border-volt/25 bg-[linear-gradient(180deg,var(--color-volt-soft),color-mix(in_oklab,var(--color-volt-soft)_35%,var(--color-pane))_70%)]">
      {!ringingMe && <CallNotices call={call} className="mx-3 mt-2" />}
      <div className="flex items-center gap-3 px-3 py-2">
        <button type="button" aria-label={`Go to ${call.friendName}`} className="flex min-w-0 flex-1 items-center gap-3 text-left" onClick={go}>
          {ringingMe &&
            (call.group && chat ? (
              <GroupAvatar people={chat.members} size="sm" />
            ) : (
              <Avatar name={call.friendName} color={caller?.color ?? "#6c7168"} src={caller?.avatar ?? null} size="sm" />
            ))}
          <span className="min-w-0 flex-1">
            {ringingMe ? (
              <>
                <span className="block truncate text-[13px] font-medium">{call.friendName}</span>
                <span className="block truncate text-[11.5px] text-muted">{call.group ? `${caller?.name ?? "Someone"} is calling` : "Calling you"}</span>
              </>
            ) : (
              <>
                <CallDoing call={call} />
                <span className="block truncate text-[11.5px] text-muted">{call.friendName}</span>
              </>
            )}
          </span>
        </button>
        {ringingMe ? (
          <>
            <Button size="sm" variant="danger" onClick={() => void attempt(() => api.declineCall())}>
              <PhoneOff className="size-4" />
              Decline
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                void attempt(() => api.answerCall());
                go();
              }}
            >
              <Phone className="size-4" />
              Answer
            </Button>
          </>
        ) : (
          <CallControls call={call} bar />
        )}
      </div>
    </div>
  );
}

const PEOPLE = "selfchat-show-people";

/** Whether the people show under what you're watching. Kept on this device. */
export const useShowPeople = create<{ show: boolean; set: (show: boolean) => void }>((set) => ({
  show: localStorage.getItem(PEOPLE) !== "0",
  set: (show) => {
    set({ show });
    localStorage.setItem(PEOPLE, show ? "1" : "0");
  },
}));

/** How long the mouse stays still before the bars in full screen fade away. */
const BARS_IDLE_MS = 2500;

/** The window full screen: the app's window in the app (its shell on Android), the page in a browser. */
function useFullScreen() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (androidShell()?.setFullScreen) return;
    if (isTauri()) {
      const win = getCurrentWindow();
      const check = () => void win.isFullscreen().then(setOn, () => {});
      check();
      let stop: (() => void) | undefined;
      let gone = false;
      void win.onResized(check).then((u) => (gone ? u() : (stop = u)));
      return () => {
        gone = true;
        stop?.();
      };
    }
    const change = () => setOn(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);
  const set = useCallback(async (want: boolean) => {
    try {
      const shell = androidShell();
      if (shell?.setFullScreen) {
        shell.setFullScreen(want);
        setOn(want);
      } else if (isTauri()) {
        await getCurrentWindow().setFullscreen(want);
        setOn(want);
      } else if (want) await document.documentElement.requestFullscreen();
      else if (document.fullscreenElement) await document.exitFullscreen();
    } catch {
      // Full screen isn't allowed here; what you watch still fills the window.
    }
  }, []);
  return { on, set };
}

/** A slider isn't typing: keys still work after moving one. */
const typingIn = (t: EventTarget | null) => t instanceof HTMLElement && !(t instanceof HTMLInputElement && t.type === "range") && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/**
 * Full screen: one video (a shared screen or a camera) over the whole
 * display, with the others and the call's buttons on top of it. They fade
 * away while the mouse is still and come back when it moves. Esc, F,
 * double-clicking and its button all leave it.
 */
export function FullScreen({
  open,
  title,
  onClose,
  strip,
  controls,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  strip: ReactNode;
  controls: ReactNode;
  children: ReactNode;
}) {
  const full = useFullScreen();
  const [idle, setIdle] = useState(false);
  const { show: people, set: setPeople } = useShowPeople();
  // The people and the call's buttons, tucked away by hand to see the whole picture.
  const [tucked, setTucked] = useState(false);
  const over = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const wake = useCallback(() => {
    setIdle(false);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => !over.current && setIdle(true), BARS_IDLE_MS);
  }, []);
  useEffect(() => {
    if (!open) return;
    over.current = false;
    wake();
    return () => clearTimeout(timer.current);
  }, [open, wake]);
  // Tab stays in here, and focus goes back to the button that opened it.
  const box = useRef<HTMLDivElement>(null);
  useFocusTrap(box, open);
  useEffect(() => {
    if (open) box.current?.focus();
  }, [open]);
  // The window covers the display while this is open. Leaving full screen
  // some other way (the system's own key or button) closes this too.
  const setFull = full.set;
  const was = useRef(false);
  const on = useRef(full.on);
  on.current = full.on;
  useEffect(() => {
    // A phone's app has the whole display already, apart from Android's bars.
    if (!open || (isMobileDevice && !androidShell()?.setFullScreen)) return;
    // Already full screen before this opened: it stays that way after.
    const before = on.current;
    if (!before) void setFull(true);
    return () => {
      was.current = false;
      if (!before) void setFull(false);
    };
  }, [open, setFull]);
  useEffect(() => {
    if (full.on) was.current = open;
    else if (open && was.current) onClose();
  }, [full.on, open, onClose]);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      wake();
      if (e.defaultPrevented || typingIn(e.target)) return;
      if (e.key === "Escape" || ((e.key === "f" || e.key === "F") && !e.ctrlKey && !e.metaKey && !e.altKey)) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open, onClose, wake]);
  const hold = { onPointerEnter: () => (over.current = true), onPointerLeave: () => ((over.current = false), wake()), onFocus: wake };
  const bars = { animate: { opacity: idle ? 0 : 1 }, transition: { duration: 0.2 }, style: { pointerEvents: idle ? "none" : "auto" } } as const;
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key="full"
          ref={box}
          tabIndex={-1}
          {...fade}
          role="dialog"
          aria-modal="true"
          aria-label={`${title}, full screen`}
          onPointerMove={wake}
          onPointerDown={wake}
          className={cn("fixed inset-0 z-40 bg-black text-white outline-none", idle && "cursor-none")}
        >
          <div className="absolute inset-0" onDoubleClick={isMobileDevice ? undefined : onClose}>
            {children}
          </div>
          <motion.div
            {...bars}
            className="pointer-events-none absolute top-0 left-0 max-w-[60%] px-4 pt-[calc(16px+env(safe-area-inset-top))]"
            style={{ pointerEvents: "none" }}
          >
            <p className="truncate rounded-xl border border-white/15 bg-black/80 px-3 py-1.5 text-[13.5px] font-medium shadow-pop backdrop-blur-md">{title}</p>
          </motion.div>
          <motion.div
            {...bars}
            {...hold}
            className="absolute inset-x-0 bottom-0 flex flex-col items-center gap-3 px-4 pb-[calc(16px+env(safe-area-inset-bottom))]"
          >
            <AnimatePresence initial={false}>
              {strip && people && !tucked && (
                <motion.div key="people" {...collapse} className="flex max-w-full justify-center overflow-hidden">
                  {strip}
                </motion.div>
              )}
            </AnimatePresence>
            {/* The call's buttons in the middle; the view's own at the right. */}
            <div className="grid w-full grid-cols-[1fr_auto_1fr] items-center gap-3">
              <span />
              <AnimatePresence initial={false}>
                {!tucked && (
                  <motion.div key="controls" {...fade} className="rounded-2xl border border-white/15 bg-black/80 px-3 py-2 shadow-pop backdrop-blur-md">
                    {controls}
                  </motion.div>
                )}
              </AnimatePresence>
              <div role="toolbar" aria-label="Full screen controls" className="col-start-3 flex items-center gap-0.5 justify-self-end rounded-xl border border-white/15 bg-black/80 p-1 shadow-pop backdrop-blur-md">
                <button
                  type="button"
                  aria-pressed={tucked}
                  aria-label={tucked ? "Show call controls" : "Hide call controls"}
                  data-tooltip={tucked ? "Show call controls" : "Hide call controls"}
                  onClick={() => setTucked(!tucked)}
                  className="flex size-9 items-center justify-center rounded-lg text-white hover:bg-white/15"
                >
                  {tucked ? <ChevronUp className="size-[18px]" /> : <ChevronDown className="size-[18px]" />}
                </button>
                {strip && !tucked && (
                  <button
                    type="button"
                    aria-pressed={people}
                    aria-label={people ? "Hide people" : "Show people"}
                    data-tooltip={people ? "Hide people" : "Show people"}
                    onClick={() => setPeople(!people)}
                    className="flex size-9 items-center justify-center rounded-lg text-white hover:bg-white/15"
                  >
                    <Users className="size-[18px]" />
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Exit full screen"
                  data-tooltip="Exit full screen (Esc)"
                  onClick={onClose}
                  className="flex size-9 items-center justify-center rounded-lg text-white hover:bg-white/15"
                >
                  <Minimize className="size-[18px]" />
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

/**
 * Your own shared screen, as others see it. It stops drawing while selfchat
 * isn't the window in front (you're in the app you're sharing, say), which
 * saves the work of showing it; others still see your screen.
 */
export function MyScreenPreview({ stream }: { stream: MediaStream }) {
  const front = useInFront();
  return (
    <div className="relative h-full w-full">
      <SelfView stream={front ? stream : null} className="scale-x-100 object-contain" />
      {!front && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/80 p-3 text-center text-[12.5px] leading-snug text-white/80">
          Preview paused while you're in another app. Others still see your screen.
        </div>
      )}
    </div>
  );
}

/** Someone's camera or shared screen, drawn as it arrives from the call. */
export function PersonVideo({ identity, name, track = "camera" }: { identity: string; name: string; track?: VideoTrackName }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    setDrawn(false);
    return canvas.current ? videoHub.show(VideoHub.key(identity, track), canvas.current, () => setDrawn(true)) : undefined;
  }, [identity, track]);
  return (
    <>
      <canvas ref={canvas} role="img" aria-label={track === "screen" ? `${name}'s screen` : `${name}'s camera`} className="h-full w-full object-contain" />
      {/* Until the first picture: a black box would look broken. */}
      {!drawn && (
        <span role="status" aria-label="Loading" className="pointer-events-none absolute inset-0 flex items-center justify-center text-white/70">
          <Spinner />
        </span>
      )}
    </>
  );
}

/** The unstable connection notice, once it has lasted; it stays a moment after things recover. */
export function useQualityNotice(call: CallInfo, name: (identity: string) => string): string | null {
  const now = qualityNotice(call, name);
  const [shown, setShown] = useState<string | null>(null);
  const showing = useRef(false);
  showing.current = shown != null;
  useEffect(() => {
    // Changing whose side it is doesn't wait.
    const wait = now == null ? NOTICE_GONE_AFTER_MS : showing.current ? 0 : NOTICE_AFTER_MS;
    const t = setTimeout(() => setShown(now), wait);
    return () => clearTimeout(t);
  }, [now]);
  // Reconnecting says it better, and a new call starts clean.
  useEffect(() => setShown(null), [call.id, call.reconnecting]);
  return call.state === "active" && !call.reconnecting ? shown : null;
}

/** Finds a person in a call by identity: among the chat's people first, then your friends. */
export function useCallPeople(chatId: string | undefined) {
  const chat = useChats().data?.find((c) => c.id === chatId);
  const contacts = useContacts().data;
  return useCallback(
    (identity: string) => chat?.members.find((m) => m.identityId === identity) ?? contacts?.find((c) => c.identityId === identity),
    [chat, contacts],
  );
}

/** The way out of the call: solid red, wherever it is. */
export function LeaveButton({ call, big = false }: { call: CallInfo; big?: boolean }) {
  const label = inVoiceChannel(call) ? "Leave voice channel" : call.state === "ringing" ? "Cancel call" : "End call";
  return (
    <Button
      size={big ? "icon" : "icon-sm"}
      variant="danger"
      className={cn("rounded-full bg-danger-fill text-on-danger hover:bg-danger-fill/85", big ? "ml-2 w-14 max-sm:ml-0 max-sm:w-9" : "w-11")}
      aria-label={label}
      data-tooltip={label}
      onClick={() => void attempt(() => api.hangUp())}
    >
      {/* Bigger than the other call icons: the way out should be the easiest thing to find. */}
      <PhoneOff className="!size-6" />
    </Button>
  );
}

/**
 * The call's buttons: your microphone and the call's sound, each with an
 * arrow for its device and volume, Share screen (with your camera behind its
 * arrow; it gets a button of its own while it's on), and hanging up. `big` in the big call view (its menus open downwards there). `fill`
 * spreads them over the corner's width, where hanging up has its own place.
 * `leave` is off where the corner has it.
 */
export function CallControls({ call, big = false, bar = false, up = false, fill = false, leave = !fill }: { call: CallInfo; big?: boolean; bar?: boolean; up?: boolean; fill?: boolean; leave?: boolean }) {
  const size = big ? "icon" : "icon-sm";
  // Menus open above controls at the bottom (the corner dock, the focus
  // view's floating bar), below everywhere else.
  const above = up || (!big && !bar);
  const off = "bg-danger/15 text-danger hover:bg-danger/25";
  const microphoneKey = useShortcutLabel("microphone");
  const soundKey = useShortcutLabel("sound");
  const tip = (text: string, key: string | null) => (key ? `${text} (${key})` : text);
  // An older community server doesn't pass cameras on.
  const noCamera = !call.cameras && !call.camera;
  const group = cn("flex", fill && "flex-1 rounded-[10px] bg-surface-2");
  const main = fill && "w-auto min-w-0 flex-1 px-0";
  return (
    <div className={cn("flex shrink-0 items-center", fill ? "w-full gap-1.5" : big ? "gap-2" : "gap-0.5")}>
      <span className={group}>
        <Button
          variant={big ? "secondary" : "ghost"}
          size={size}
          aria-pressed={!call.microphone || call.mutedByModerator}
          aria-label={call.mutedByModerator ? "A moderator turned off your microphone" : call.microphone ? "Mute microphone" : "Unmute microphone"}
          data-tooltip={call.mutedByModerator ? "A moderator turned off your microphone" : tip(call.microphone ? "Mute microphone" : "Unmute microphone", microphoneKey)}
          className={cn("rounded-r-none", main, (!call.microphone || call.mutedByModerator) && off)}
          onClick={() => void attempt(() => api.setMicrophone(!call.microphone))}
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.span key={call.microphone && !call.mutedByModerator ? "on" : "off"} {...fade} className="inline-flex">
              {call.microphone && !call.mutedByModerator ? <Mic /> : <MicOff />}
            </motion.span>
          </AnimatePresence>
        </Button>
        <AudioMenu call={call} kind="microphone" above={above} big={big} />
      </span>
      <span className={group}>
        <Button
          variant={big ? "secondary" : "ghost"}
          size={size}
          aria-pressed={call.deafened}
          aria-label={call.deafened ? "Turn on sound" : "Turn off sound"}
          data-tooltip={tip(call.deafened ? "Turn on sound" : "Turn off sound", soundKey)}
          className={cn("rounded-r-none", main, call.deafened && off)}
          onClick={() => void attempt(() => api.setDeafened(!call.deafened))}
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.span key={call.deafened ? "off" : "on"} {...fade} className="inline-flex">
              {call.deafened ? <HeadphoneOff /> : <Headphones />}
            </motion.span>
          </AnimatePresence>
        </Button>
        <AudioMenu call={call} kind="speaker" above={above} big={big} />
      </span>
      {CAN_DO_VIDEO && (call.camera || !CAN_SHARE_SCREEN) && (
        <Button
          variant={big ? "secondary" : "ghost"}
          size={size}
          aria-pressed={!!call.camera}
          aria-label={call.camera ? "Turn off camera" : noCamera ? CAMERAS_TOO_OLD : "Turn on camera"}
          data-tooltip={call.camera ? "Turn off camera" : noCamera ? CAMERAS_TOO_OLD : "Turn on camera"}
          disabled={call.state !== "active" || noCamera}
          className={cn(fill && "w-auto min-w-0 flex-1 bg-surface-2 px-0", call.camera && "bg-volt-soft text-volt-text")}
          onClick={() => void setCamera(!call.camera)}
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.span key={call.camera ? "on" : "off"} {...fade} className="inline-flex">
              {call.camera ? <Video /> : <VideoOff />}
            </motion.span>
          </AnimatePresence>
        </Button>
      )}
      {CAN_DO_VIDEO && CAN_SHARE_SCREEN && <ShareControl call={call} big={big} above={above} fill={fill} />}
      {leave && <LeaveButton call={call} big={big} />}
    </div>
  );
}

/**
 * How long after answering a call through a relay still counts as finding
 * its direct way: a new connection starts through a relay and usually goes
 * direct within seconds.
 */
const CALL_SETTLING_MS = 20_000;

/** How the call is connected, in a word or two: still settling says it's connecting, not "Through a relay". */
function callRoute(call: CallInfo, now: number): string | null {
  if (call.direct == null) return null;
  // A voice channel always goes through its community server.
  if (findChannel(call.chatId)) return "Through the community server";
  if (call.direct) return "Direct";
  return call.answeredAt != null && now - call.answeredAt < CALL_SETTLING_MS ? "Connecting directly…" : "Through a relay";
}

/** "Excellent · 18 ms · Direct", for the bars' tooltip. */
export function signalText(call: CallInfo, rttMs = call.rttMs): string {
  if (call.reconnecting) return "Reconnecting…";
  if (call.state !== "active") return "Connecting…";
  return [
    call.quality ? QUALITY_TEXT[call.quality] : "Checking the connection",
    rttMs != null ? `${rttMs} ms` : null,
    callRoute(call, Date.now()),
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * The bars' tooltip with the round trip as it is now: the same once-a-second
 * sample Call details shows. The call's own round trip only follows big
 * changes (so the screen isn't redrawn for every wobble), so on its own it
 * could say 8 ms while Call details said 3.
 */
export function useSignalText(call: CallInfo): string {
  const live = useCallHistory((s) => (s.callId === call.id ? s.samples[s.samples.length - 1]?.stats.rttMs : undefined));
  return signalText(call, live ?? call.rttMs);
}

/** The time now, ticking every second while `on`. */
export function useNow(on: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

/** How long after you're in that who else is in a call stops being news. */
const SETTLE_MS = 4500;

/**
 * The call's sounds on this device: ringback while your call rings them,
 * then connected or you join, ended or you leave, no answer, declined or
 * busy, reconnected, dropped, others coming and going in a group call, and
 * clicks for your microphone and sound. `playSound` decides whether each
 * plays (your settings, Do not disturb).
 */
function useCallSounds(call: CallInfo | null) {
  const before = useRef<CallInfo | null>(null);
  /** When this device got into the call that's on, or back into it. */
  const joinedAt = useRef(0);
  const ringback = useRef<LoopHandle | null>(null);
  // Why calls ended in a way of their own (declined, busy, dropped), by call.
  const trouble = useRef(new Map<string, CallTrouble>());
  useEffect(
    () =>
      api.onEvent((e) => {
        if (e.kind === "callTrouble") trouble.current.set(e.callId, e.trouble);
      }),
    [],
  );
  const ringingOut = !!call && call.outgoing && call.state === "ringing";
  // Ringback runs while your call rings, and stops the moment that changes.
  useEffect(() => {
    if (!ringingOut) return;
    let stopped = false;
    void playLoop("ringback", { every: 2050 }).then((h) => (stopped ? h.stop() : (ringback.current = h)));
    return () => {
      stopped = true;
      ringback.current?.stop();
      ringback.current = null;
    };
  }, [ringingOut, call?.id]);
  useEffect(() => {
    const was = before.current;
    before.current = call;
    if (call?.state === "active" && (was?.id !== call.id || was.state !== "active")) joinedAt.current = Date.now();
    // Back after a drop, people arrive again too.
    if (was?.reconnecting && call && !call.reconnecting) joinedAt.current = Date.now();
    const ended = was && was.id !== call?.id ? was.id : null;
    const sounds = callSounds(was, call, {
      trouble: ended ? trouble.current.get(ended) : undefined,
      room: (c) => {
        const info = c as CallInfo;
        return info.group || findChannel(info.chatId)?.channel.kind === "voice";
      },
      settled: Date.now() - joinedAt.current > SETTLE_MS,
    });
    if (ended) trouble.current.delete(ended);
    for (const sound of sounds) void playSound(sound);
  }, [call]);
}

/** How long opening the app may take to hear the call its notification was about. */
const ANSWER_WITHIN_MS = 20_000;

/** Answers this call once the app hears it ringing: it may only just have started. Never another call. */
async function answerWhenRinging(callId: string) {
  const until = Date.now() + ANSWER_WITHIN_MS;
  while (Date.now() < until) {
    const call = await api.currentCall().catch(() => null);
    if (call?.id === callId) {
      if (call.state === "ringing" && !call.outgoing) await api.answerCall().catch((e) => useNotice.getState().set(errorMessage(e)));
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

/** Android: Answer on a ringing call's notification, which opens the app (MainActivity.kt). */
function useAnswerFromNotification() {
  useEffect(() => {
    const w = window as unknown as { __selfchatAnswerCall?: (callId: string) => void };
    w.__selfchatAnswerCall = (callId) => void answerWhenRinging(callId);
    return () => {
      delete w.__selfchatAnswerCall;
    };
  }, []);
}

/** Rings while a call rings this device, and says so if the window isn't in front. */
function useIncomingRing(call: CallInfo | null, callerName?: string) {
  const ringing = call && !call.outgoing && call.state === "ringing" ? call : null;
  const id = ringing?.id;
  const name = ringing?.friendName;
  const chatId = ringing?.chatId;
  const group = ringing?.group;
  useEffect(() => {
    if (!id) return;
    const stop = startRinging();
    // Android shows its own, to answer or decline (see wake.rs).
    if (isTauri() && !isAndroid && !document.hasFocus()) {
      void (async () => {
        if (await isDnd()) return;
        void api.requestAttention().catch(() => {});
        const body = group ? `${callerName ?? "Someone"} is calling the group` : "Calling you";
        if (await canNotify()) sendNotification({ title: name ?? "Call", body, extra: { chatId } });
      })();
    }
    return stop;
    // The caller's name may arrive a moment after the ring; it doesn't ring again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, name, chatId, group]);
}

/** A call that ended, in its chat. */
export function CallRow({ m, fresh, canCall }: { m: Message; fresh?: boolean; canCall: boolean }) {
  const call = m.call;
  if (!call) return null;
  const missed = call.outcome !== "answered";
  const Icon = call.group && !missed ? Users : missed && !m.mine ? PhoneMissed : m.mine ? PhoneOutgoing : PhoneIncoming;
  return (
    <motion.div {...(fresh ? arrive : {})} className="my-1.5 flex justify-center px-4">
      <div className="flex items-center gap-2 rounded-full border border-line bg-pane px-3 py-1 text-[12px]">
        <Icon className={missed && !m.mine ? "size-3.5 text-danger" : "size-3.5 text-muted"} />
        <span>{m.body}</span>
        <span className="text-faint">{new Date(m.sentAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
        {missed && canCall && (
          <Button variant="link" className="text-[12px]" onClick={() => void startCall(m.chatId)}>
            Call back
          </Button>
        )}
      </div>
    </motion.div>
  );
}

/** How often an open list of devices looks for ones plugged in or removed. */
const DEVICES_EVERY_MS = 2000;

/**
 * The microphones and speakers there are, which ones calls use and how
 * loud, with ways to change them. Changes apply to a call straight away.
 * Used by the call's menus and by Settings › Sounds.
 */
export function useCallAudio(enabled = true) {
  const qc = useQueryClient();
  // Listed fresh each time: headphones come and go.
  const devices = useQuery({ queryKey: ["call-devices"], queryFn: () => api.callDevices(), enabled, staleTime: 0, refetchInterval: enabled ? DEVICES_EVERY_MS : false });
  const choose = useMutation({
    mutationFn: ({ kind, id }: { kind: CallDeviceKind; id: string | null }) => api.setCallDevice(kind, id),
    onSuccess: (d) => qc.setQueryData(["call-devices"], d),
  });
  const setVolume = (kind: CallDeviceKind, percent: number) => {
    qc.setQueryData<CallDevices>(["call-devices"], (d) =>
      d ? { ...d, ...(kind === "microphone" ? { microphoneVolume: percent } : { speakerVolume: percent }) } : d,
    );
    void api.setCallVolume(kind, percent).catch((e) => useNotice.getState().set(errorMessage(e)));
  };
  return { devices, choose, setVolume };
}

const AUDIO_TEXT = {
  microphone: { device: "Microphone", volume: "Microphone volume", menu: "Microphone and its volume" },
  speaker: { device: "Speaker", volume: "Speaker volume", menu: "Speaker and its volume" },
} as const;

/**
 * The arrow joined to the microphone or sound button: its switch and
 * shortcut, which device the call uses, how loud, your microphone's level
 * and how you talk, and a way to Settings.
 */
function AudioMenu({ call, kind, above = false, big = false }: { call: CallInfo; kind: CallDeviceKind; above?: boolean; big?: boolean }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const placeMenu = useMenuPosition(above ? "above" : "below", ref, menuRef);
  const { devices, choose, setVolume } = useCallAudio(open);
  const levels = useCallLevels(open && kind === "microphone");
  const voice = useVoiceSettings();
  const shortcut = useShortcutLabel(kind === "microphone" ? "microphone" : "sound");
  const talkKey = useShortcutLabel("talk");
  const text = AUDIO_TEXT[kind];

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !menuRef.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const WIDTH = 280;
  const toggle = () => {
    setPicking(false);
    setOpen((o) => !o);
  };

  const d = devices.data;
  const list = d ? (kind === "microphone" ? d.microphones : d.speakers) : [];
  const chosen = d ? (kind === "microphone" ? d.microphone : d.speaker) : null;
  const system = d ? (kind === "microphone" ? d.systemMicrophone : d.systemSpeaker) : null;
  const chosenName = (chosen != null && list.find((x) => x.id === chosen)?.name) || "Same as the system";
  const volume = d ? (kind === "microphone" ? d.microphoneVolume : d.speakerVolume) : 100;
  const off = kind === "microphone" ? !call.microphone : !!call.deafened;
  const switchText = kind === "microphone" ? (off ? "Unmute microphone" : "Mute microphone") : off ? "Turn on sound" : "Turn off sound";
  const SwitchIcon = kind === "microphone" ? (off ? Mic : MicOff) : off ? Headphones : HeadphoneOff;
  const processed = kind === "microphone" && !!d && !!voice.settings && processingOn(voice.settings) && looksProcessed(micInUse(d));

  return (
    <>
      <Button
        ref={ref}
        variant={big ? "secondary" : "ghost"}
        size={big ? "icon" : "icon-sm"}
        aria-label={text.menu}
        aria-expanded={open}
        aria-haspopup="menu"
        data-tooltip={text.menu}
        data-tooltip-side={above ? undefined : "bottom"}
        className={cn("rounded-l-none text-muted", big ? "w-6 border-l-0" : "w-4")}
        onClick={toggle}
      >
        <ChevronUp className={cn("size-3.5! transition-transform", open === above && "rotate-180")} />
      </Button>
      {createPortal(
        <AnimatePresence>
          {open && (
            <motion.div
              {...(above ? popUp : popDown)}
              ref={placeMenu}
              role="menu"
              aria-label={text.menu}
              style={{ position: "fixed", width: WIDTH, transformOrigin: above ? "bottom center" : "top center" }}
              className={cn(menuPanel, "z-50 max-h-[calc(100vh-5rem)]")}
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => void attempt(() => (kind === "microphone" ? api.setMicrophone(off) : api.setDeafened(!off)))}
                className={settingsMenuItem}
              >
                <SwitchIcon className="size-4 text-muted" />
                <span className="min-w-0 flex-1 truncate">{switchText}</span>
                {shortcut && <Kbd>{shortcut}</Kbd>}
              </button>
              <div className="my-1.5 h-px bg-line" />
              {d ? (
                <>
                  <LinkRow menu title={text.device} detail={chosenName} aria-expanded={picking} onClick={() => setPicking((p) => !p)} />
                  <AnimatePresence initial={false}>
                    {picking && (
                      <motion.div key="list" {...collapse} className="overflow-hidden">
                        <DeviceList
                          title={text.device}
                          devices={list}
                          chosen={chosen}
                          system={system}
                          onChoose={(id) => {
                            choose.mutate({ kind, id });
                            setPicking(false);
                          }}
                        />
                      </motion.div>
                    )}
                  </AnimatePresence>
                  <div className="my-1.5 h-px bg-line" />
                  <div className="px-2.5 py-1.5">
                    <CallVolume label={text.volume} value={volume} onChange={(v) => setVolume(kind, v)} />
                  </div>
                  {kind === "microphone" && (
                    <div className="px-2.5 pt-1 pb-2">
                      <p className="mb-1.5 text-[13.5px] font-medium">Microphone level</p>
                      <LevelMeter db={levels?.microphoneDb ?? null} thresholdDb={voice.settings?.inputMode === "voiceActivity" ? (levels?.thresholdDb ?? null) : null} />
                    </div>
                  )}
                  <AnimatePresence initial={false}>
                    {processed && voice.settings && (
                      <motion.div key="hint" {...collapse} className="overflow-hidden">
                        <div className="px-2.5 py-2">
                          <SettingsNote>This microphone looks like another app's output. Turn off selfchat's processing to avoid doing it twice.</SettingsNote>
                          <Button size="sm" variant="link" className="text-[12px]" onClick={() => voice.change({ processing: processingOff(voice.settings!) })}>
                            Turn off processing
                          </Button>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </>
              ) : devices.error ? (
                <p className="px-2.5 py-2 text-[12.5px] text-danger">{errorMessage(devices.error)}</p>
              ) : (
                <div className="flex justify-center py-4">
                  <Spinner />
                </div>
              )}
              {choose.error && <p className="px-2.5 pt-1 pb-1.5 text-[12px] text-danger">{errorMessage(choose.error)}</p>}
              {kind === "microphone" && voice.settings && (
                <>
                  <div className="my-1.5 h-px bg-line" />
                  <div role="group" aria-label="How you talk">
                    {INPUT_MODES.map((m) => {
                      const on = voice.settings!.inputMode === m.value;
                      return (
                        <button
                          key={m.value}
                          type="button"
                          role="menuitemradio"
                          aria-checked={on}
                          onClick={() => voice.change({ inputMode: m.value })}
                          className={cn(settingsMenuItem, on && "font-medium")}
                        >
                          <span className="min-w-0 flex-1 truncate">{m.label}</span>
                          {m.value === "pushToTalk" && talkKey && <Kbd>{talkKey}</Kbd>}
                          {on && <Check className="text-volt-text" />}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
              <div className="my-1.5 h-px bg-line" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  void navigate({ to: "/settings", hash: "voice" });
                }}
                className={settingsMenuItem}
              >
                <Settings className="size-4 text-muted" />
                Voice and video settings
              </button>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}

export const INPUT_MODES: { value: InputMode; label: string }[] = [
  { value: "voiceActivity", label: "Voice activity" },
  { value: "pushToTalk", label: "Push to talk" },
];

/** With push to talk: which key to hold, or a way to choose one. */
export function TalkHint({ className }: { className?: string }) {
  const navigate = useNavigate();
  const mode = useVoiceSettings().settings?.inputMode;
  const key = useShortcutLabel("talk");
  return (
    <AnimatePresence initial={false}>
      {mode === "pushToTalk" && (
        <motion.div key="talk" {...collapse} className="overflow-hidden">
          <p className={cn("flex flex-wrap items-center gap-1 text-[11.5px] text-muted", className)}>
            {key ? (
              <>
                Hold <Kbd>{key}</Kbd> to talk, while selfchat is in front.
              </>
            ) : (
              <Button variant="link" className="text-[11.5px]" onClick={() => void navigate({ to: "/settings", hash: "voice" })}>
                Choose a push to talk key
              </Button>
            )}
          </p>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function DeviceList({
  title,
  devices,
  chosen,
  system,
  onChoose,
}: {
  title: string;
  devices: CallDevice[];
  chosen: CallDevices["microphone"];
  system: string | null;
  onChoose: (id: string | null) => void;
}) {
  // A device you picked that isn't connected now: calls use the system's.
  const missing = chosen != null && !devices.some((d) => d.id === chosen);
  const items: { id: string | null; name: string; detail?: string }[] = [
    { id: null, name: "Same as the system", detail: system ?? undefined },
    ...devices.map((d) => ({ id: d.id, name: d.name })),
  ];
  return (
    <div role="group" aria-label={title}>
      {items.map((item) => {
        const on = item.id === chosen || (item.id === null && missing);
        return (
          <button
            key={item.id ?? "system"}
            type="button"
            role="menuitemradio"
            aria-checked={on}
            onClick={() => onChoose(item.id)}
            className={cn(settingsMenuItem, on && "font-medium")}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate">{item.name}</span>
              {item.detail && <span className={cn(settingsDetail, "block font-normal")}>{item.detail}</span>}
            </span>
            {on && <Check className="text-volt-text" />}
          </button>
        );
      })}
    </div>
  );
}

/**
 * "Join" for the call going on in a group, with who's in it. Shows nothing
 * when no call is going, or you're in it. In the chat's header (`people`
 * adds their pictures); the chat list has its own, beside the row.
 */
export function JoinCall({ chat, people = false, className }: { chat: ChatSummary; people?: boolean; className?: string }) {
  const call = useCall().data ?? null;
  const me = useProfile();
  if (!chat.groupCall || chat.left || call?.chatId === chat.id) return null;
  const { names, ids } = peopleInCall(chat, me?.identityId);
  const busy = !!call;
  const who = names.length ? `In the call: ${whoText(names)}` : "A call is going";
  return (
    <span className={cn("flex items-center gap-2", className)}>
      {people && ids.length > 0 && (
        <span className="flex -space-x-1.5" data-tooltip={who} data-tooltip-side="bottom" aria-hidden>
          {ids.slice(0, 4).map((id) => {
            const p = chat.members.find((m) => m.identityId === id);
            return (
              <span key={id} className="rounded-[9px] ring-2 ring-pane">
                <Avatar name={p?.name ?? "?"} color={p?.color ?? "#6c7168"} src={p?.avatar ?? null} size="xs" />
              </span>
            );
          })}
        </span>
      )}
      <Button
        size="sm"
        variant="primary"
        aria-label={`Join the call. ${who}.`}
        data-tooltip={busy ? "You're already in a call" : chat.groupCall.full ? "This call is full" : who}
        data-tooltip-side="bottom"
        disabled={busy}
        onClick={(e) => {
          e.stopPropagation();
          void joinCall(chat.id);
        }}
      >
        <Phone />
        Join
      </Button>
    </span>
  );
}

/**
 * The green "Live" pill in the titlebar while you're in a group call: its
 * group's name, and a click goes to the group's chat. Mount in the titlebar.
 */
export function LiveCallPill() {
  const call = useCall().data ?? null;
  const navigate = useNavigate();
  // A voice channel has its own pill in the titlebar.
  const live = !!call && call.group && call.state === "active" && !inVoiceChannel(call);
  return (
    <AnimatePresence initial={false}>
      {live && call && (
        <motion.button
          key="live"
          {...fade}
          type="button"
          onClick={() => void navigate({ to: "/direct/$chatId", params: { chatId: call.chatId } })}
          aria-label={`Group call in ${call.friendName}. Open the chat.`}
          data-tooltip={`In a group call: ${call.friendName}`}
          data-tooltip-side="bottom"
          className="mr-1 flex max-w-48 items-center gap-1.5 rounded-full border border-success/40 bg-success/10 px-2.5 py-0.5 text-[11.5px] font-medium text-success hover:bg-success/15"
        >
          <span aria-hidden className="relative flex size-2 shrink-0">
            <span className="absolute inline-flex size-full rounded-full bg-success opacity-60 motion-safe:animate-ping" />
            <span className="relative inline-flex size-2 rounded-full bg-success" />
          </span>
          <span className="shrink-0">Live</span>
          <span aria-hidden className="shrink-0 opacity-60">
            ·
          </span>
          <span className="truncate">{call.friendName}</span>
        </motion.button>
      )}
    </AnimatePresence>
  );
}
