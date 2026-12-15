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
import { Check, ChevronDown, ChevronRight, ChevronUp, HeadphoneOff, Headphones, Maximize, Maximize2, Mic, MicOff, Minimize, MonitorUp, MonitorX, RefreshCw, Settings, Phone, PhoneIncoming, PhoneMissed, PhoneOff, PhoneOutgoing, Users, Video, VideoOff, WifiOff, X } from "@selfchat/ui/icons";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { sendNotification } from "@tauri-apps/plugin-notification";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { Avatar, Button, GroupAvatar, Kbd, Shimmer, Spinner, arrive, cn, collapse, fade, pop, popDown, popUp } from "@selfchat/ui";
import {
  api,
  errorMessage,
  type CallDevice,
  type CallDeviceKind,
  type CallDevices,
  type CallInfo,
  type CallPerson,
  type CallQuality,
  type ChatSummary,
  type InputMode,
  type Message,
} from "../core/api";
import { useAppState, useCall, useChats, useContacts, useProfile } from "../core/queries";
import { isMobileDevice } from "../lib/platform";
import { useCallSampling } from "../lib/call-history";
import { canNotify, isDnd } from "../core/presence";
import { QUALITY_TEXT } from "../lib/call-details";
import { peopleInCall, whoText } from "../lib/group-call";
import { callVideoText } from "../lib/call-video-text";
import { callSounds, type CallTrouble } from "../lib/sound-rules";
import { NOTICE_AFTER_MS, NOTICE_GONE_AFTER_MS, qualityNotice } from "../lib/call-quality";
import { looksProcessed, micInUse } from "../lib/mic-hint";
import { findChannel } from "../core/communities";
import { useCallKeys, useShortcutLabel, useVoiceSettings } from "../core/voice";
import { CallVolume, LevelMeter, SignalBars } from "./audio-controls";
import { SelfView } from "./camera";
import { useInFront } from "../lib/in-front";
import { useGameDetection } from "../core/game-detection";
import { setCamera, stopScreenShare, useCallVideo, useMyVideo, useScreenShare, useShowingTracks, videoHub } from "../core/video";
import { CAN_SHARE_SCREEN, ScreenPicker, ShareControl, shareScreen } from "./share-screen";
import type { VideoTrackName } from "../lib/video-frame";
import { CAN_DO_VIDEO, VideoHub } from "../lib/video-codec";
import { CallDetailsDialog } from "./call-details-dialog";
import { PersonVolume, type VolumeTarget } from "./person-volume";
import { processingOff, processingOn } from "./voice-settings";
import { playLoop, playSound, startRinging, type LoopHandle } from "../core/sounds";

/** A short note about a call that ended before it showed, like "Bob can't take a call right now." */
const useNotice = create<{ text: string | null; set: (text: string | null) => void }>((set) => ({
  text: null,
  set: (text) => set({ text }),
}));

const NOTICE_FOR_MS = 6000;

/** Calls the friend in a direct chat, or everyone in a group. Problems show in the call bar. */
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

/** Joins the call going on in a group. Problems (it's over, or full) show in the call bar. */
export async function joinCall(chatId: string) {
  useNotice.getState().set(null);
  try {
    await api.joinCall(chatId);
  } catch (e) {
    useNotice.getState().set(errorMessage(e));
  }
}

async function attempt(action: () => Promise<void>) {
  try {
    await action();
  } catch (e) {
    useNotice.getState().set(errorMessage(e));
  }
}

/** "3:07", or "1:02:03" for an hour or more. */
export function callClock(ms: number) {
  const secs = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(secs / 3600);
  const m = Math.floor(secs / 60) % 60;
  const s = String(secs % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** The bar for the call on this device, or a note about one that couldn't start. Mount once. */
export function CallBar() {
  const call = useCall().data ?? null;
  const notice = useNotice((s) => s.text);
  const clear = useNotice((s) => s.set);
  const find = useCallPeople(call?.chatId);
  useIncomingRing(call, call && !call.outgoing && call.group ? find(call.friendId)?.name : undefined);
  useCallSounds(call);
  useCallKeys(call);
  useCallSampling(call?.state === "active" ? call.id : null);
  useCallVideo(call);
  useGameDetection(call);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => clear(null), NOTICE_FOR_MS);
    return () => clearTimeout(t);
  }, [notice, clear]);

  return (
    <AnimatePresence initial={false}>
      {call ? (
        <motion.div key={call.id} {...collapse} className="overflow-hidden">
          <CallPanel call={call} />
        </motion.div>
      ) : notice ? (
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
  );
}

/** Who's talking, and your microphone's level, a few times a second while the call is live. */
export function useCallLevels(live: boolean) {
  return useQuery({ queryKey: ["call-levels"], queryFn: () => api.callLevels(), enabled: live, refetchInterval: live ? 150 : false }).data;
}

/** Open the call on the person selected in the voice channel. */
export function watchStream(identity: string) {
  useCallOpen.setState({ open: true, watch: identity });
}

const useCallOpen = create<{ open: boolean; watch: string | null; toggle: () => void; close: () => void }>((set) => ({
  open: false,
  watch: null,
  toggle: () => set((s) => ({ open: !s.open })),
  close: () => set({ open: false, watch: null }),
}));

/**
 * The strip across the top while a call rings or runs: both of you, with a
 * green ring around whoever's talking. Answering and declining happen here.
 * Clicking it opens the big call view: both pictures large, with the
 * call's controls centred under them. The controls also live in the corner
 * (`CallDock`).
 */
function CallPanel({ call }: { call: CallInfo }) {
  const navigate = useNavigate();
  const find = useCallPeople(call.chatId);
  const chat = useChats().data?.find((c) => c.id === call.chatId);
  const me = useAppState().data?.profile;
  const ringingMe = !call.outgoing && call.state === "ringing";
  const live = call.state === "active";
  const levels = useCallLevels(live);
  const open = useCallOpen((s) => s.open) && !ringingMe;
  const toggle = useCallOpen((s) => s.toggle);
  const close = useCallOpen((s) => s.close);
  // A new call starts with the strip closed.
  useEffect(() => close, [call.id, close]);
  // Everyone else on the call. In a group: the people in it so far; while it
  // rings you, whoever called.
  const friend: CallPerson[] = call.friendId ? [{ identity: call.friendId, muted: false, deafened: false, quality: null, reconnecting: false }] : [];
  const others = call.group ? (call.people.length > 0 || call.outgoing ? call.people : friend) : call.people.length > 0 ? call.people : friend;
  const tiles: Tile[] = others.map((p) => {
    const person = find(p.identity);
    return {
      identity: p.identity,
      name: person?.name ?? (call.group ? "Someone" : call.friendName),
      color: person?.color ?? "#6c7168",
      src: person?.avatar ?? null,
      speaking: call.group ? !!levels?.talking.includes(p.identity) : !!levels?.them,
      muted: p.muted,
      soundOff: p.deafened,
      quality: p.quality,
      reconnecting: p.reconnecting || call.reconnecting,
      camera: !!p.camera,
      screen: !!p.screen,
    };
  });
  // Video: the first person whose camera shows fills the view; yours is small
  // in its corner.
  // What's showing: shared screens, then cameras.
  const screens = useShowingTracks(tiles.filter((t) => t.screen).map((t) => t.identity), "screen");
  const showing = useShowingTracks(tiles.filter((t) => t.camera).map((t) => t.identity), "camera");
  const myCamera = useMyVideo((s) => s.camera);
  // Something you clicked to see big, while it shows.
  const [pinned, setPinned] = useState<{ identity: string; track: VideoTrackName } | null>(null);
  const watch = useCallOpen((s) => s.watch);
  useEffect(() => {
    if (watch) {
      setPinned({ identity: watch, track: "screen" });
      useCallOpen.setState({ watch: null });
    }
  }, [watch]);
  const isShowing = (x: { identity: string; track: VideoTrackName }) => (x.track === "screen" ? screens : showing).includes(x.identity);
  const pin = pinned && isShowing(pinned) ? pinned : null;
  // A shared screen takes the stage; in a direct call, so does their camera.
  // A group with cameras and no screen gets a grid of everyone instead.
  const firstScreen = tiles.find((t) => screens.includes(t.identity));
  const stagePick: { identity: string; track: VideoTrackName } | null =
    pin ?? (firstScreen ? { identity: firstScreen.identity, track: "screen" } : !call.group && showing[0] ? { identity: showing[0], track: "camera" } : null);
  const stageTile = stagePick ? tiles.find((t) => t.identity === stagePick.identity) : undefined;
  const stage = stagePick && stageTile ? { ...stageTile, track: stagePick.track } : null;
  const grid = !stage && call.group && (showing.length > 0 || !!myCamera);
  const sharing = useScreenShare((s) => s.stream);
  const withAudio = useScreenShare((s) => s.withAudio);
  const sharingWhat = useScreenShare((s) => s.what);
  const videoError = useMyVideo((s) => s.error);
  const stageBox = useRef<HTMLDivElement>(null);
  // The focus view: the stage over the whole window. It closes when there's nothing to show.
  const [focus, setFocus] = useState(false);
  const focused = focus && !!stage && open;
  useEffect(() => setFocus(false), [call.id]);
  useEffect(() => {
    if (!stage) setFocus(false);
  }, [!!stage]); // eslint-disable-line react-hooks/exhaustive-deps
  const stageTitle = stage ? (stage.track === "screen" ? `${stage.name}'s screen` : stage.name) : "";
  // Your own shared screen shows small, so you can see what others see;
  // clicking it shows it nearly as big as the window.
  const myScreen = sharing ? <MyScreenPreview stream={sharing} /> : null;
  const [myFocus, setMyFocus] = useState(false);
  const showMine = useCallback(() => {
    setFocus(false);
    setMyFocus(true);
  }, []);
  useEffect(() => {
    if (!sharing) setMyFocus(false);
  }, [!!sharing]); // eslint-disable-line react-hooks/exhaustive-deps
  const showStrip = !!stage && (call.group || screens.length > 1 || (stage.track === "screen" && showing.length > 0) || !!sharing);
  // Someone's video starting opens the big view, so it can be seen.
  const anyVideo = screens.length + showing.length;
  useEffect(() => {
    if (anyVideo > 0 && !ringingMe) useCallOpen.setState({ open: true });
  }, [anyVideo > 0, ringingMe]); // eslint-disable-line react-hooks/exhaustive-deps
  const [volume, setVolume] = useState<VolumeTarget | null>(null);
  const closeVolume = useCallback(() => setVolume(null), []);
  useEffect(() => {
    if (!open) setVolume(null);
  }, [open, call.id]);
  // The video on the stage, with their camera in the corner while they share
  // their screen, and yours (which you can drag aside) in a direct call.
  const stageVideo = (big: boolean) =>
    stage && (
      <>
        <PersonVideo identity={stage.identity} name={stage.name} track={stage.track} />
        {stage.track === "screen" && showing.includes(stage.identity) && !pin && !big && (
          <div className={"absolute top-2 right-12 aspect-video w-[18%] min-w-24 overflow-hidden rounded-lg border border-white/20 bg-black"}>
            <PersonVideo identity={stage.identity} name={stage.name} track="camera" />
          </div>
        )}
        {myCamera && !call.group && (
          // Your own picture: small, and you can move it out of the way.
          <motion.div
            drag
            dragConstraints={stageBox}
            dragMomentum={false}
            dragElastic={0}
            aria-label="Your camera"
            className={cn(
              "absolute right-3 bottom-3 aspect-video min-w-28 cursor-grab overflow-hidden rounded-lg border border-white/20 bg-black shadow-pane active:cursor-grabbing",
              big ? "w-[16%] max-w-72" : "w-[22%]",
            )}
          >
            <SelfView stream={myCamera} />
          </motion.div>
        )}
      </>
    );
  // Everyone else under the stage, small: click one with video to see it big.
  const strip = showStrip && stage && (
    <div className="flex max-w-full gap-2 overflow-x-auto pb-1">
                  {me && (
                    <VideoTile
                      className="w-36 shrink-0"
                      name={me.name}
                      label="You"
                      color={me.color}
                      src={me.avatar ?? null}
                      speaking={!!levels?.me}
                      muted={!call.microphone}
                      video={myCamera ? <SelfView stream={myCamera} /> : null}
                    />
                  )}
                  {me && myScreen && <VideoTile className="w-36 shrink-0" name={me.name} label="Your screen" color={me.color} src={me.avatar ?? null} speaking={false} video={myScreen} onPick={showMine} />}
                  {tiles.flatMap((t) => {
                    const out: { key: string; track: VideoTrackName }[] = [];
                    if (screens.includes(t.identity)) out.push({ key: `${t.identity}:screen`, track: "screen" });
                    out.push({ key: `${t.identity}:camera`, track: "camera" });
                    return out
                      .filter((x) => !(stage.identity === t.identity && stage.track === x.track))
                      .map((x) => {
                        const has = x.track === "screen" || showing.includes(t.identity);
                        return (
                          <VideoTile
                            key={x.key}
                            className="w-36 shrink-0"
                            name={x.track === "screen" ? `${t.name}'s screen` : t.name}
                            color={t.color}
                            src={t.src}
                            speaking={x.track === "camera" && t.speaking}
                            muted={x.track === "camera" && t.muted}
                            video={has ? <PersonVideo identity={t.identity} name={t.name} track={x.track} /> : null}
                            onPick={has ? () => setPinned({ identity: t.identity, track: x.track }) : undefined}
                          />
                        );
                      });
                  })}
                </div>
  );
  const voiceNotice = useQualityNotice(call, (id) => find(id)?.name ?? "Someone");
  // The voice can be fine while the connection is too slow for your video: say that too.
  const videoSlow = useMyVideo((s) => Object.values(s.sending).some((v) => v?.struggling));
  const notice = voiceNotice ?? (videoSlow && call.state === "active" ? "Your connection is too slow for your video, so it's sent at a lower quality." : null);
  const videoNews = !open && !ringingMe && call.state === "active" ? callVideoText(tiles, !!myCamera) : null;
  const callerName = !call.outgoing ? find(call.friendId)?.name : undefined;
  return (
    <div className="relative mx-2 mb-2 overflow-hidden rounded-2xl border border-volt/25 bg-[linear-gradient(180deg,var(--color-volt-soft),color-mix(in_oklab,var(--color-volt-soft)_35%,var(--color-pane))_70%)]">
      <div className="flex items-center gap-3 px-3 py-2">
        <button
          type="button"
          aria-expanded={ringingMe ? undefined : open}
          aria-label={ringingMe ? undefined : open ? "Make the call smaller" : "Make the call bigger"}
          data-tooltip={ringingMe ? undefined : open ? "Make smaller" : "Make bigger"}
          data-tooltip-side="bottom"
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
          onClick={() => (ringingMe ? void navigate({ to: "/direct/$chatId", params: { chatId: call.chatId } }) : toggle())}
        >
          <AnimatePresence initial={false}>
            {!open && (
              <motion.span key="small" {...fade} className="flex items-center -space-x-1.5">
                {me && <SpeakingAvatar name={me.name} color={me.color} src={me.avatar ?? null} speaking={!!levels?.me} label="You" muted={!call.microphone} soundOff={call.deafened} />}
                {call.group && tiles.length === 0 && chat ? (
                  <GroupAvatar people={chat.members} size="sm" className="ml-1.5" />
                ) : (
                  tiles.slice(0, 4).map((t) => (
                    <SpeakingAvatar key={t.identity} name={t.name} color={t.color} src={t.src} speaking={t.speaking} label={t.name} muted={t.muted} soundOff={t.soundOff} />
                  ))
                )}
                {tiles.length > 4 && <span className="relative z-10 flex h-7 items-center rounded-[11px] bg-surface-2 px-1.5 text-[11px] text-muted ring-2 ring-[color-mix(in_oklab,var(--color-volt-soft),var(--color-pane))]">+{tiles.length - 4}</span>}
              </motion.span>
            )}
          </AnimatePresence>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-medium">{call.friendName}</p>
            <CallLine call={call} callerName={callerName} />
          </div>
          {!ringingMe && <ChevronDown aria-hidden className={cn("size-4 shrink-0 text-muted transition-transform", open && "rotate-180")} />}
        </button>
        {ringingMe ? (
          <>
            <Button size="sm" variant="danger" onClick={() => void attempt(() => api.declineCall())}>
              <PhoneOff className="size-4" />
              Decline
            </Button>
            <Button size="sm" variant="primary" onClick={() => void attempt(() => api.answerCall())}>
              <Phone className="size-4" />
              Answer
            </Button>
          </>
        ) : call.state === "ringing" ? (
          !open && (
            <Button size="sm" variant="danger" onClick={() => void attempt(() => api.hangUp())}>
              <PhoneOff className="size-4" />
              Cancel
            </Button>
          )
        ) : (
          // Small: everything you'd reach for without opening it.
          !open && <CallControls call={call} bar />
        )}
      </div>
      <AnimatePresence initial={false}>
        {videoNews && (
          // While the call is small: whose screen or camera is on, so nothing shows unnoticed.
          <motion.div key="video-news" {...collapse} className="overflow-hidden">
            <p role="status" className="mx-3 mb-2 flex items-center gap-2 rounded-lg bg-volt/10 px-3 py-1.5 text-[12.5px]">
              {tiles.some((t) => t.screen) ? <MonitorUp aria-hidden className="size-3.5 shrink-0 text-volt-text" /> : <Video aria-hidden className="size-3.5 shrink-0 text-volt-text" />}
              <span className="min-w-0 flex-1 truncate">{videoNews}</span>
              <button type="button" className="font-medium text-volt-text hover:underline" onClick={toggle}>
                Show
              </button>
            </p>
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {sharing && (
          <motion.div key="sharing" {...collapse} className="overflow-hidden">
            <div role="status" className="mx-3 mb-2 flex items-center gap-2.5 rounded-xl border border-volt/20 bg-volt/10 py-1 pr-1 pl-3">
              {/* Live: a soft pulse, like a recording light. */}
              <span aria-hidden className="relative flex size-2 shrink-0">
                <span className="absolute inset-0 animate-ping rounded-full bg-volt opacity-60" />
                <span className="relative size-2 rounded-full bg-volt" />
              </span>
              <p className="min-w-0 flex-1 truncate text-[12.5px]">
                <span className="font-medium">You're sharing</span>
                <span className="text-muted">{sharingWhat ? ` · ${sharingWhat}` : " your screen"}{withAudio && " with game audio"}</span>
              </p>
              <Button size="sm" variant="ghost" className="text-fg" onClick={() => void shareScreen()}>
                <RefreshCw />
                Switch
              </Button>
              <Button size="sm" variant="danger" onClick={() => void stopScreenShare()}>
                <MonitorX />
                Stop
              </Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {videoError && (
          <motion.div key="video-error" {...collapse} className="overflow-hidden">
            <p role="alert" className="mx-3 mb-2 flex items-center gap-2 rounded-lg bg-danger/10 px-3 py-1.5 text-[12.5px]">
              <VideoOff aria-hidden className="size-3.5 shrink-0 text-danger" />
              <span className="flex-1">{videoError}</span>
              <button type="button" className="text-muted hover:text-fg" onClick={() => useMyVideo.getState().set({ error: null })}>
                OK
              </button>
            </p>
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {notice && (
          <motion.div key="quality" {...collapse} className="overflow-hidden">
            <p role="status" className="mx-3 mb-2 flex items-center gap-2 rounded-lg bg-warning/10 px-3 py-1.5 text-[12.5px]">
              <WifiOff aria-hidden className="size-3.5 shrink-0 text-warning" />
              {notice}
            </p>
          </motion.div>
        )}
      </AnimatePresence>
      <PersonVolume at={volume} onClose={closeVolume} />
      <AnimatePresence initial={false}>
        {open && (
          <motion.div key="big" {...collapse} className="overflow-hidden">
            <div className="flex flex-col items-center gap-5 px-4 pt-3 pb-5">
              {stage && !focused && (
                <div
                  ref={stageBox}
                  onDoubleClick={() => setFocus(true)}
                  className="relative aspect-video h-[min(44vh,440px)] max-w-full overflow-hidden rounded-xl bg-black"
                >
                  {stageVideo(false)}
                  <span className="absolute bottom-2 left-2 rounded-md bg-black/55 px-2 py-0.5 text-[12px] text-white">{stageTitle}</span>
                  <button
                    type="button"
                    aria-label="Open focus view"
                    data-tooltip="Focus view"
                    data-tooltip-side="left"
                    onClick={() => setFocus(true)}
                    className="absolute top-2 right-2 flex size-8 items-center justify-center rounded-lg bg-black/45 text-white/90 hover:bg-black/65"
                  >
                    <Maximize2 className="size-4" />
                  </button>
                </div>
              )}
              {focused && (
                <p className="flex items-center gap-2 text-[12.5px] text-muted">
                  {stageTitle} is open in focus view.
                  <button type="button" className="font-medium text-fg hover:underline" onClick={() => setFocus(false)}>
                    Show it here
                  </button>
                </p>
              )}
              {showStrip && !focused && strip}
              {grid && (
                // A group with cameras on: everyone, in a grid.
                <PeopleGrid
                  count={tiles.length + (me ? 1 : 0) + (me && myScreen ? 1 : 0)}
                  tiles={[
                    ...(me
                      ? [
                          <VideoTile
                            key="me"
                            name={me.name}
                            label="You"
                            color={me.color}
                            src={me.avatar ?? null}
                            speaking={!!levels?.me}
                            muted={!call.microphone}
                            video={myCamera ? <SelfView stream={myCamera} /> : null}
                          />,
                          ...(myScreen ? [<VideoTile key="my-screen" name={me.name} label="Your screen" color={me.color} src={me.avatar ?? null} speaking={false} video={myScreen} onPick={showMine} />] : []),
                        ]
                      : []),
                    ...tiles.map((t) => (
                      <VideoTile
                        key={t.identity}
                        name={t.name}
                        color={t.color}
                        src={t.src}
                        speaking={t.speaking}
                        muted={t.muted}
                        reconnecting={t.reconnecting}
                        video={showing.includes(t.identity) ? <PersonVideo identity={t.identity} name={t.name} /> : null}
                        onPick={showing.includes(t.identity) ? () => setPinned({ identity: t.identity, track: "camera" }) : undefined}
                        onVolume={(x, y) => setVolume({ identity: t.identity, name: t.name, x, y })}
                      />
                    )),
                  ]}
                />
              )}
              {!grid && !showStrip && (
              <div className="flex flex-wrap items-start justify-center gap-3">
                {myScreen && !stage && (
                  <div className="flex flex-col items-center gap-2">
                    <OwnScreenTile onOpen={showMine}>{myScreen}</OwnScreenTile>
                    <span className="text-[13px] font-medium">Your screen</span>
                  </div>
                )}
                {me && myCamera && !stage ? (
                  <div className="flex flex-col items-center gap-2">
                    <div className="aspect-video w-56 overflow-hidden rounded-xl bg-black">
                      <SelfView stream={myCamera} />
                    </div>
                    <span className="text-[13px] font-medium">You</span>
                  </div>
                ) : me && !myCamera && !stage && (
                  <CallPerson
                    name={me.name}
                    color={me.color}
                    src={me.avatar ?? null}
                    speaking={!!levels?.me}
                    label="You"
                    muted={!call.microphone}
                    soundOff={call.deafened}
                  />
                )}
                {tiles.filter((t) => t.identity !== stage?.identity).map((t) => (
                  <CallPerson
                    key={t.identity}
                    name={t.name}
                    color={t.color}
                    src={t.src}
                    speaking={t.speaking}
                    label={t.name}
                    muted={t.muted}
                    soundOff={t.soundOff}
                    reconnecting={t.reconnecting}
                    // In a group call: how each connection is, and their volume.
                    quality={call.group && call.state === "active" ? t.quality : undefined}
                    onVolume={call.group ? (x, y) => setVolume({ identity: t.identity, name: t.name, x, y }) : undefined}
                  />
                ))}
              </div>
              )}
              {pin && (
                <button type="button" className="-mt-2 text-[12.5px] text-muted hover:text-fg" onClick={() => setPinned(null)}>
                  Back to the usual view
                </button>
              )}
              <div className="rounded-2xl border border-line bg-surface/85 p-1.5 shadow-pane backdrop-blur">
                <CallControls call={call} big />
              </div>
              <TalkHint />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      {CAN_SHARE_SCREEN && <ScreenPicker />}
      <FocusView open={myFocus && !!sharing} title="Your screen" onClose={() => setMyFocus(false)} strip={null} controls={<CallControls call={call} big up />}>
        <div className="h-full w-full">{myFocus && sharing && <MyScreenPreview stream={sharing} />}</div>
      </FocusView>
      <FocusView open={focused} title={stageTitle} onClose={() => setFocus(false)} strip={showStrip ? strip : null} controls={<CallControls call={call} big up />}>
        <div ref={stageBox} className="relative h-full w-full">
          {focused && stageVideo(true)}
        </div>
      </FocusView>
    </div>
  );
}

/** How long the mouse stays still before the focus view's bars fade away. */
const FOCUS_IDLE_MS = 2500;

/** The window full screen: the app's window in the app, the page in a browser. */
function useFullScreen() {
  const [on, setOn] = useState(false);
  useEffect(() => {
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
      if (isTauri()) {
        await getCurrentWindow().setFullscreen(want);
        setOn(want);
      } else if (want) await document.documentElement.requestFullscreen();
      else if (document.fullscreenElement) await document.exitFullscreen();
    } catch {
      // Full screen isn't allowed here; the focus view still fills the window.
    }
  }, []);
  return { on, set };
}

const typingIn = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/**
 * The focus view: one video (a shared screen or a camera) as big as the
 * window, the others in a strip under it, and the call's buttons. The bars
 * fade away while the mouse is still and come back when it moves. Full
 * screen makes the window cover the display. Esc leaves full screen, then
 * the focus view; F and double-clicking switch full screen.
 */
function FocusView({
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
  const [people, setPeople] = useState(true);
  const over = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const wake = useCallback(() => {
    setIdle(false);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => !over.current && setIdle(true), FOCUS_IDLE_MS);
  }, []);
  useEffect(() => {
    if (!open) return;
    wake();
    return () => clearTimeout(timer.current);
  }, [open, wake]);
  // Leaving the focus view leaves full screen too.
  const fullOn = useRef(full.on);
  fullOn.current = full.on;
  const setFull = full.set;
  useEffect(() => {
    if (!open && fullOn.current) void setFull(false);
  }, [open, setFull]);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      wake();
      if (e.defaultPrevented || typingIn(e.target)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        if (fullOn.current) void setFull(false);
        else onClose();
      } else if ((e.key === "f" || e.key === "F") && !e.ctrlKey && !e.metaKey && !e.altKey && !isMobileDevice) {
        e.preventDefault();
        void setFull(!fullOn.current);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open, onClose, setFull, wake]);
  const hold = { onPointerEnter: () => (over.current = true), onPointerLeave: () => ((over.current = false), wake()), onFocus: wake };
  const bars = { animate: { opacity: idle ? 0 : 1 }, transition: { duration: 0.2 }, style: { pointerEvents: idle ? "none" : "auto" } } as const;
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key="focus"
          {...fade}
          role="dialog"
          aria-modal="true"
          aria-label={`${title}, focus view`}
          onPointerMove={wake}
          onPointerDown={wake}
          className={cn(
            "fixed inset-x-0 bottom-0 z-40 flex flex-col bg-black text-white",
            // Below the window's titlebar, so minimise, maximise and close stay in reach; full screen has none.
            full.on || isMobileDevice ? "top-0" : "top-11",
            idle && "cursor-none",
          )}
          style={{
            paddingTop: "env(safe-area-inset-top)",
            paddingRight: "env(safe-area-inset-right)",
            paddingBottom: "env(safe-area-inset-bottom)",
            paddingLeft: "env(safe-area-inset-left)",
          }}
        >
          <div className="relative min-h-0 flex-1" onDoubleClick={isMobileDevice ? undefined : () => void setFull(!full.on)}>
            {children}
            <motion.div
              {...bars}
              {...hold}
              className={cn(
                "absolute inset-x-0 top-0 flex items-center gap-2 bg-gradient-to-b from-black/70 to-transparent px-4 pt-3 pb-8",
              )}
            >
              <p className="min-w-0 flex-1 truncate text-[14px] font-medium">{title}</p>
            </motion.div>
          </div>
          <motion.div {...bars} {...hold} className="flex shrink-0 flex-col items-center gap-3 px-4 pt-3 pb-4">
            <AnimatePresence initial={false}>
              {strip && people && (
                <motion.div key="people" {...collapse} className="flex max-w-full justify-center overflow-hidden">
                  {strip}
                </motion.div>
              )}
            </AnimatePresence>
            {/* The call's buttons in the middle; the view's own at the right. */}
            <div className="grid w-full grid-cols-[1fr_auto_1fr] items-center gap-3">
              <span />
              <div className="rounded-2xl bg-white/10 px-3 py-2 backdrop-blur">{controls}</div>
              <div className="flex items-center justify-end gap-1">
                {strip && (
                  <button
                    type="button"
                    aria-pressed={people}
                    aria-label={people ? "Hide people" : "Show people"}
                    data-tooltip={people ? "Hide people" : "Show people"}
                    onClick={() => setPeople(!people)}
                    className="flex size-9 items-center justify-center rounded-lg text-white/85 hover:bg-white/15 hover:text-white"
                  >
                    <Users className="size-[18px]" />
                  </button>
                )}
                {!isMobileDevice && (
                  <button
                    type="button"
                    aria-label={full.on ? "Exit full screen" : "Full screen"}
                    data-tooltip={full.on ? "Exit full screen (F)" : "Full screen (F)"}
                    onClick={() => void setFull(!full.on)}
                    className="flex size-9 items-center justify-center rounded-lg text-white/85 hover:bg-white/15 hover:text-white"
                  >
                    {full.on ? <Minimize className="size-[18px]" /> : <Maximize className="size-[18px]" />}
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Close focus view"
                  data-tooltip="Close focus view (Esc)"
                  onClick={onClose}
                  className="flex size-9 items-center justify-center rounded-lg text-white/85 hover:bg-white/15 hover:text-white"
                >
                  <X className="size-[18px]" />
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

/** One other person in the call, as the big view and the strip show them. */
interface Tile {
  identity: string;
  name: string;
  color: string;
  src: string | null;
  speaking: boolean;
  muted: boolean;
  soundOff: boolean;
  quality: CallPerson["quality"];
  reconnecting: boolean;
  /** Their camera is on (their video may not have arrived yet). */
  camera: boolean;
  /** They're sharing their screen. */
  screen: boolean;
}

/**
 * One person (or one shared screen) in the grid or under the stage: their
 * video, or their picture when there's none, with a green ring while they
 * talk. Clicking one with video shows it big; right-clicking sets their
 * volume in a group call.
 */
/**
 * Your own shared screen, as others see it. It stops drawing while selfchat
 * isn't the window in front (you're in the app you're sharing, say), which
 * saves the work of showing it; others still see your screen.
 */
function MyScreenPreview({ stream }: { stream: MediaStream }) {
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

/** Your shared screen's preview in the call: click it to see it nearly as big as the window. */
function OwnScreenTile({ children, onOpen }: { children: ReactNode; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label="Show your screen large"
      data-tooltip="Show it large"
      className="group relative aspect-video w-80 max-w-full overflow-hidden rounded-xl border border-line bg-black"
    >
      {children}
      <span
        aria-hidden
        className="absolute top-2 right-2 flex size-8 items-center justify-center rounded-lg bg-black/55 text-white/90 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
      >
        <Maximize2 className="size-4" />
      </span>
    </button>
  );
}

function VideoTile({
  name,
  label,
  color,
  src,
  speaking,
  muted = false,
  reconnecting = false,
  video,
  onPick,
  onVolume,
  className,
}: {
  name: string;
  /** What the tile says, when it isn't their name ("You"). */
  label?: string;
  color: string;
  src: string | null;
  speaking: boolean;
  muted?: boolean;
  reconnecting?: boolean;
  video: ReactNode | null;
  onPick?: () => void;
  onVolume?: (x: number, y: number) => void;
  className?: string;
}) {
  return (
    <div
      role={onPick ? "button" : undefined}
      tabIndex={onPick ? 0 : undefined}
      aria-label={onPick ? `Show ${label ?? name} big` : (label ?? name)}
      onClick={onPick}
      onKeyDown={(e) => onPick && (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onPick())}
      onContextMenu={
        onVolume
          ? (e) => {
              e.preventDefault();
              onVolume(e.clientX, e.clientY);
            }
          : undefined
      }
      className={cn("relative aspect-video overflow-hidden rounded-xl bg-black/30", onPick && "cursor-pointer", reconnecting && "opacity-60", className)}
    >
      {video ?? (
        <span className="flex h-full items-center justify-center">
          <Avatar name={name} color={color} src={src} size="lg" />
        </span>
      )}
      <AnimatePresence>
        {speaking && <motion.span key="talking" {...fade} aria-hidden className="pointer-events-none absolute inset-0 rounded-xl ring-2 ring-success ring-inset" />}
      </AnimatePresence>
      <span className="absolute bottom-1.5 left-1.5 flex max-w-[calc(100%-12px)] items-center gap-1 rounded-md bg-black/55 px-1.5 py-0.5 text-[11.5px] text-white">
        {muted && <MicOff aria-label="Muted" className="size-3 shrink-0" />}
        <span className="truncate">{label ?? name}</span>
      </span>
    </div>
  );
}

/** A grid of tiles sized to fit the view: 2 across up to 4 people, then 3. */
function PeopleGrid({ count, tiles }: { count: number; tiles: ReactNode[] }) {
  const cols = count <= 1 ? 1 : count <= 4 ? 2 : 3;
  const rows = Math.ceil(count / cols);
  return (
    <div
      className="grid w-full gap-2"
      style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, maxWidth: `calc(min(46vh, 460px) * ${(16 * cols) / (9 * rows)})` }}
    >
      {tiles}
    </div>
  );
}

/** Someone's camera or shared screen, drawn as it arrives from the call. */
function PersonVideo({ identity, name, track = "camera" }: { identity: string; name: string; track?: VideoTrackName }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => (canvas.current ? videoHub.show(VideoHub.key(identity, track), canvas.current) : undefined), [identity, track]);
  return <canvas ref={canvas} role="img" aria-label={track === "screen" ? `${name}'s screen` : `${name}'s camera`} className="h-full w-full object-contain" />;
}

/** The unstable connection notice, once it has lasted; it stays a moment after things recover. */
function useQualityNotice(call: CallInfo, name: (identity: string) => string): string | null {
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
function useCallPeople(chatId: string | undefined) {
  const chat = useChats().data?.find((c) => c.id === chatId);
  const contacts = useContacts().data;
  return useCallback(
    (identity: string) => chat?.members.find((m) => m.identityId === identity) ?? contacts?.find((c) => c.identityId === identity),
    [chat, contacts],
  );
}

/** One person in the big call view: a large picture with the talking ring, and their name. */
function CallPerson({
  name,
  color,
  src,
  speaking,
  label,
  muted = false,
  soundOff = false,
  reconnecting = false,
  quality,
  onVolume,
}: {
  name: string;
  color: string;
  src: string | null;
  speaking: boolean;
  label: string;
  muted?: boolean;
  soundOff?: boolean;
  reconnecting?: boolean;
  /** Their connection, shown as bars, in a group call. */
  quality?: CallQuality | null;
  /** Opens their volume, by a click or a right-click. */
  onVolume?: (x: number, y: number) => void;
}) {
  const picture = (
    <span className="relative inline-flex">
      <motion.span initial={false} animate={{ opacity: reconnecting ? 0.45 : 1 }} className="inline-flex">
        <Avatar name={name} color={color} src={src} size="xl" />
      </motion.span>
    </span>
  );
  return (
    <div
      style={{
        background: `radial-gradient(120% 90% at 50% 35%, color-mix(in oklab, ${color} 26%, transparent), transparent 72%), var(--color-surface)`,
      }}
      className={cn(
        "relative flex aspect-video w-56 max-w-full flex-col items-center justify-center gap-2 overflow-hidden rounded-2xl border",
        speaking && !reconnecting ? "border-success/70 shadow-[0_0_0_1px_var(--color-success),0_0_24px_-6px_var(--color-success)]" : "border-line",
      )}
      onContextMenu={
        onVolume &&
        ((e) => {
          e.preventDefault();
          // The keyboard's menu key has no pointer: open under the picture.
          const r = e.currentTarget.getBoundingClientRect();
          onVolume(e.clientX || r.left, e.clientY || r.bottom);
        })
      }
    >
      {onVolume ? (
        <button
          type="button"
          aria-haspopup="dialog"
          aria-label={`${name}'s volume`}
          data-tooltip="Volume"
          className="rounded-[30px]"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onVolume(r.left, r.bottom + 6);
          }}
        >
          {picture}
        </button>
      ) : (
        picture
      )}
      {/* Their name and microphone at the bottom left, their connection at the bottom right. */}
      <span className="absolute bottom-2 left-2 flex max-w-[70%] items-center gap-1.5 rounded-lg bg-black/45 px-2 py-0.5 text-[12px] font-medium text-white">
        <AnimatePresence initial={false}>
          {(muted || soundOff) && (
            <motion.span key="muted" {...pop} aria-hidden className="flex text-danger">
              {soundOff ? <HeadphoneOff className="size-3.5" /> : <MicOff className="size-3.5" />}
            </motion.span>
          )}
        </AnimatePresence>
        <span className="truncate">{name}</span>
      </span>
      {reconnecting ? (
        <span className="absolute right-2 bottom-2 rounded-lg bg-black/45 px-2 py-0.5 text-[11.5px] text-warning">
          <Shimmer>Reconnecting…</Shimmer>
        </span>
      ) : (
        quality !== undefined && (
          <span
            className="absolute right-2 bottom-2 flex rounded-lg bg-black/45 px-1.5 py-1"
            role="img"
            aria-label={quality ? `Connection: ${QUALITY_TEXT[quality]}` : "Checking the connection"}
            data-tooltip={quality ? QUALITY_TEXT[quality] : "Checking the connection"}
          >
            <SignalBars quality={quality} />
          </span>
        )
      )}
      <span className="sr-only">
        {speaking ? `${label} is talking.` : ""} {soundOff ? `${label} turned off sound.` : muted ? `${label} muted the microphone.` : ""}
      </span>
    </div>
  );
}

/** A picture with a green ring while its person talks, and a badge when their microphone or sound is off. */
function SpeakingAvatar({
  name,
  color,
  src,
  speaking,
  label,
  muted = false,
  soundOff = false,
}: {
  name: string;
  color: string;
  src: string | null;
  speaking: boolean;
  label: string;
  muted?: boolean;
  soundOff?: boolean;
}) {
  return (
    <span className="relative inline-flex rounded-[11px] ring-2 ring-[color-mix(in_oklab,var(--color-volt-soft),var(--color-pane))]">
      <Avatar name={name} color={color} src={src} size="sm" />
      <AnimatePresence>
        {speaking && (
          <motion.span
            key="talking"
            {...fade}
            aria-hidden
            className="pointer-events-none absolute -inset-[3px] rounded-[12px] ring-2 ring-success"
          />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {(muted || soundOff) && (
          <motion.span key="off" {...pop} aria-hidden className="absolute -right-1 -bottom-1 z-10 flex size-3.5 items-center justify-center rounded-full bg-danger text-white">
            {soundOff ? <HeadphoneOff className="size-2.5" /> : <MicOff className="size-2.5" />}
          </motion.span>
        )}
      </AnimatePresence>
      <span className="sr-only">
        {speaking ? `${label} is talking. ` : ""}
        {soundOff ? `${label} turned off sound.` : muted ? `${label} muted the microphone.` : ""}
      </span>
    </span>
  );
}

/**
 * The call's buttons: your microphone and the call's sound, each with an
 * arrow for its device and volume, and hanging up. Small in the corner,
 * `big` in the big call view (its menus open downwards there).
 */
function CallControls({ call, big = false, bar = false, up = false }: { call: CallInfo; big?: boolean; bar?: boolean; up?: boolean }) {
  const size = big ? "icon" : "icon-sm";
  // Menus open above controls at the bottom (the corner dock, the focus
  // view's floating bar), below everywhere else.
  const above = up || (!big && !bar);
  const off = "bg-danger/15 text-danger hover:bg-danger/25";
  const microphoneKey = useShortcutLabel("microphone");
  const soundKey = useShortcutLabel("sound");
  const tip = (text: string, key: string | null) => (key ? `${text} (${key})` : text);
  // Voice channels can share a screen once the server acknowledges support.
  const voiceOnly = findChannel(call.chatId)?.channel.kind === "voice";
  return (
    <div className={cn("flex shrink-0 items-center", big ? "gap-2" : "gap-0.5")}>
      <span className="flex">
        <Button
          variant={big ? "secondary" : "ghost"}
          size={size}
          aria-pressed={!call.microphone || call.mutedByModerator}
          aria-label={call.mutedByModerator ? "A moderator turned off your microphone" : call.microphone ? "Mute microphone" : "Unmute microphone"}
          data-tooltip={call.mutedByModerator ? "A moderator turned off your microphone" : tip(call.microphone ? "Mute microphone" : "Unmute microphone", microphoneKey)}
          className={cn("rounded-r-none", (!call.microphone || call.mutedByModerator) && off)}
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
      <span className="flex">
        <Button
          variant={big ? "secondary" : "ghost"}
          size={size}
          aria-pressed={call.deafened}
          aria-label={call.deafened ? "Turn on sound" : "Turn off sound"}
          data-tooltip={tip(call.deafened ? "Turn on sound" : "Turn off sound", soundKey)}
          className={cn("rounded-r-none", call.deafened && off)}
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
      {CAN_DO_VIDEO && !voiceOnly && (
        <Button
          variant={big ? "secondary" : "ghost"}
          size={size}
          aria-pressed={!!call.camera}
          aria-label={call.camera ? "Turn off camera" : "Turn on camera"}
          data-tooltip={call.camera ? "Turn off camera" : "Turn on camera"}
          disabled={call.state !== "active"}
          className={cn(call.camera && "bg-volt-soft text-volt-text")}
          onClick={() => void setCamera(!call.camera)}
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.span key={call.camera ? "on" : "off"} {...fade} className="inline-flex">
              {call.camera ? <Video /> : <VideoOff />}
            </motion.span>
          </AnimatePresence>
        </Button>
      )}
      {/* In the big view and the small call at the top; the corner dock has no room, and the sharing bar stops it. */}
      {CAN_DO_VIDEO && CAN_SHARE_SCREEN && (big || bar) && (!voiceOnly || call.games != null) && <ShareControl call={call} big={big} above={above} />}
      <Button
        size={size}
        variant="danger"
        className={big ? "ml-2 w-14 rounded-full bg-danger text-white hover:bg-danger/85" : "ml-1"}
        aria-label="Hang up"
        data-tooltip="Hang up"
        onClick={() => void attempt(() => api.hangUp())}
      >
        <PhoneOff className="size-4" />
      </Button>
    </div>
  );
}

/**
 * The call's controls, in the corner over your own card: the connection
 * (bars; hover for the latency, click for Call details), who you're with
 * and for how long, then the call's buttons. Mount where the card is; it
 * shows only during a call.
 */
export function CallDock() {
  const call = useCall().data ?? null;
  const find = useCallPeople(call?.chatId);
  const [details, setDetails] = useState(false);
  const show = !!call && !(call.state === "ringing" && !call.outgoing);
  return (
    <AnimatePresence initial={false}>
      {show && call && (
        <motion.div key="dock" {...collapse} className="overflow-hidden border-t border-line">
          <div className="flex items-center gap-1.5 px-2.5 py-2.5">
            <button
              type="button"
              onClick={() => setDetails(true)}
              disabled={call.state !== "active"}
              aria-label={`Call details. ${signalText(call)}`}
              data-tooltip={signalText(call)}
              className="flex size-7 shrink-0 items-center justify-center rounded-lg hover:bg-hover disabled:hover:bg-transparent"
            >
              <SignalBars quality={call.reconnecting ? null : call.quality} />
            </button>
            <div className="min-w-0 flex-1">
              <p
                className={cn(
                  "truncate text-[12.5px] leading-tight font-medium",
                  call.reconnecting ? "text-warning" : call.state === "active" ? "text-success" : "text-fg",
                )}
              >
                <Shimmer active={call.reconnecting || call.state !== "active"}>
                  {call.reconnecting ? "Reconnecting…" : call.state === "active" ? "In a call" : call.state === "connecting" ? "Connecting…" : "Calling…"}
                </Shimmer>
              </p>
              <DockLine call={call} />
            </div>
            <CallControls call={call} />
          </div>
          <TalkHint className="-mt-1.5 px-3 pb-2" />
          <CallDetailsDialog open={details} onClose={() => setDetails(false)} call={call} find={find} />
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Who you're with, and the timer once the call is live: "Bob · 3:07". */
function DockLine({ call }: { call: CallInfo }) {
  const now = useNow(call.state === "active");
  return (
    <p className="flex min-w-0 items-center gap-1 text-[11.5px] leading-tight text-muted">
      <span className="truncate">{call.friendName}</span>
      {call.state === "active" && call.answeredAt != null && (
        <>
          <span aria-hidden>·</span>
          <span className="shrink-0 tabular-nums">{callClock(now - call.answeredAt)}</span>
        </>
      )}
    </p>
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
function signalText(call: CallInfo): string {
  if (call.reconnecting) return "Reconnecting…";
  if (call.state !== "active") return "Connecting…";
  return [
    call.quality ? QUALITY_TEXT[call.quality] : "Checking the connection",
    call.rttMs != null ? `${call.rttMs} ms` : null,
    callRoute(call, Date.now()),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What the call is doing: ringing, the timer, and how it's connected. */
function CallLine({ call, callerName }: { call: CallInfo; callerName?: string }) {
  const now = useNow(call.state === "active");
  if (call.problem) return <p className="truncate text-[11.5px] text-danger">{call.problem}</p>;
  if (call.state === "ringing") {
    return (
      <p className="truncate text-[11.5px] text-muted">
        <Shimmer active={call.outgoing}>{call.outgoing ? "Ringing…" : call.group ? `${callerName ?? "Someone"} is calling` : "Calling you"}</Shimmer>
      </p>
    );
  }
  if (call.state === "connecting" || call.answeredAt == null)
    return (
      <p className="text-[11.5px] text-muted">
        <Shimmer>Connecting…</Shimmer>
      </p>
    );
  if (call.reconnecting) {
    return (
      <p role="status" className="text-[11.5px] text-warning">
        <Shimmer>Reconnecting…</Shimmer>
      </p>
    );
  }
  const route = callRoute(call, now);
  return (
    <p className="flex items-center gap-1 text-[11.5px] text-muted">
      <span className="tabular-nums">{callClock(now - call.answeredAt)}</span>
      {call.group && (
        <>
          <span aria-hidden>·</span>
          <span>{call.people.length + 1} in the call</span>
        </>
      )}
      {route && (
        <>
          <span aria-hidden>·</span>
          <AnimatePresence mode="wait" initial={false}>
            <motion.span
              key={route}
              {...fade}
              data-tooltip={
                route === "Connecting directly…"
                  ? "Finding the most direct way. You can already talk, end-to-end encrypted, by way of a relay that can't hear anything."
                  : route === "Through a relay"
                    ? "A direct connection isn't possible on these networks, so a relay passes the call on. It stays end-to-end encrypted: the relay can't hear anything."
                    : call.rttMs != null
                      ? `Round trip ${call.rttMs} ms`
                      : undefined
              }
              data-tooltip-side="bottom"
              className="min-w-0 truncate"
            >
              {route === "Connecting directly…" ? <Shimmer>{route}</Shimmer> : route}
            </motion.span>
          </AnimatePresence>
        </>
      )}
    </p>
  );
}

/** The time now, ticking every second while `on`. */
function useNow(on: boolean) {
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
const SETTLE_MS = 3000;

/**
 * The call's sounds on this device: ringback while your call rings them,
 * then connected or you join, ended or you leave, no answer, declined or
 * busy, reconnected, dropped, others coming and going in a group call, and
 * clicks for your microphone and sound. `playSound` decides whether each
 * plays (your settings, Do not disturb).
 */
function useCallSounds(call: CallInfo | null) {
  const before = useRef<CallInfo | null>(null);
  /** When this device got into the call that's on. */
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
    void playLoop("ringback").then((h) => (stopped ? h.stop() : (ringback.current = h)));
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
    if (isTauri() && !document.hasFocus()) {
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
              className="z-50 max-h-[calc(100vh-5rem)] overflow-y-auto rounded-xl border border-line bg-pane p-1.5 shadow-pane"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => void attempt(() => (kind === "microphone" ? api.setMicrophone(off) : api.setDeafened(!off)))}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-hover"
              >
                <SwitchIcon className="size-4 text-muted" />
                <span className="min-w-0 flex-1 truncate">{switchText}</span>
                {shortcut && <Kbd>{shortcut}</Kbd>}
              </button>
              <div className="my-1.5 h-px bg-line" />
              {d ? (
                <>
                  <button
                    type="button"
                    aria-expanded={picking}
                    onClick={() => setPicking((p) => !p)}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-hover"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-medium">{text.device}</span>
                      <span className="block truncate text-[11.5px] text-muted">{chosenName}</span>
                    </span>
                    <ChevronRight className={cn("size-4 shrink-0 text-muted transition-transform", picking && "rotate-90")} />
                  </button>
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
                      <p className="mb-1.5 text-[13px] font-medium">Microphone level</p>
                      <LevelMeter db={levels?.microphoneDb ?? null} thresholdDb={voice.settings?.inputMode === "voiceActivity" ? (levels?.thresholdDb ?? null) : null} />
                    </div>
                  )}
                  <AnimatePresence initial={false}>
                    {processed && voice.settings && (
                      <motion.div key="hint" {...collapse} className="overflow-hidden">
                        <div className="mx-1 my-1 rounded-lg border border-line bg-surface px-2.5 py-2">
                          <p className="text-[12px] text-muted">This microphone looks like another app's output. Turn off selfchat's processing to avoid doing it twice.</p>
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
                          className={cn("flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-hover", on && "font-medium")}
                        >
                          <span className="flex size-4 shrink-0 items-center justify-center">{on && <Check className="size-4 text-volt-text" />}</span>
                          <span className="min-w-0 flex-1 truncate">{m.label}</span>
                          {m.value === "pushToTalk" && talkKey && <Kbd>{talkKey}</Kbd>}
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
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-hover"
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
function TalkHint({ className }: { className?: string }) {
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
            className={cn("flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-hover", on && "font-medium")}
          >
            <span className="flex size-4 shrink-0 items-center justify-center">{on && <Check className="size-4 text-volt-text" />}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate">{item.name}</span>
              {item.detail && <span className="block truncate text-[11.5px] font-normal text-faint">{item.detail}</span>}
            </span>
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
  const live = !!call && call.group && call.state === "active";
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
