/**
 * Calls on screen: the bar under the title bar while a call rings or runs,
 * the ringtone and notification for a call ringing this device, and the
 * call records in a chat.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronDown, ChevronRight, ChevronUp, HeadphoneOff, Headphones, Mic, MicOff, Settings, Phone, PhoneIncoming, PhoneMissed, PhoneOff, PhoneOutgoing, Users } from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import { sendNotification } from "@tauri-apps/plugin-notification";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { Avatar, Button, Dialog, GroupAvatar, Spinner, arrive, cn, collapse, fade, pop, popDown, popUp } from "@selfchat/ui";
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
  type ConnectionStats,
  type Message,
} from "../core/api";
import { useAppState, useCall, useChats, useContacts, useProfile } from "../core/queries";
import { useCallHistory, useCallSampling, useLatestCallStats } from "../lib/call-history";
import { LineChart } from "./line-chart";
import { canNotify, isDnd } from "../core/presence";
import { connectionLine, detailGroups, QUALITY_TEXT } from "../lib/call-details";
import { peopleInCall, whoText } from "../lib/group-call";
import { callEndSound, type CallTrouble } from "../lib/sound-rules";
import { playLoop, playSound, startRinging, type LoopHandle } from "../core/sounds";

/** A short note about a call that ended before it showed, like "Bob can't take a call right now." */
const useNotice = create<{ text: string | null; set: (text: string | null) => void }>((set) => ({
  text: null,
  set: (text) => set({ text }),
}));

const NOTICE_FOR_MS = 6000;

/** Calls the friend in a direct chat, or everyone in a group. Problems show in the call bar. */
export async function startCall(chatId: string) {
  useNotice.getState().set(null);
  try {
    await api.startCall(chatId);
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
  useCallSampling(call?.state === "active" ? call.id : null);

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

/** Whether the strip at the top is open to the big call view. Kept for the call. */
const useCallOpen = create<{ open: boolean; toggle: () => void; close: () => void }>((set) => ({
  open: false,
  toggle: () => set((s) => ({ open: !s.open })),
  close: () => set({ open: false }),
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
  const friend: CallPerson[] = call.friendId ? [{ identity: call.friendId, muted: false, deafened: false }] : [];
  const others = call.group ? (call.people.length > 0 || call.outgoing ? call.people : friend) : friend;
  const tiles: Tile[] = others.map((p) => {
    const person = find(p.identity);
    return {
      identity: p.identity,
      name: person?.name ?? (call.group ? "Someone" : call.friendName),
      color: person?.color ?? "#6c7168",
      src: person?.avatar ?? null,
      speaking: call.group ? !!levels?.talking.includes(p.identity) : !!levels?.them,
      muted: call.group && p.muted,
      soundOff: call.group && p.deafened,
    };
  });
  const callerName = !call.outgoing ? find(call.friendId)?.name : undefined;
  return (
    <div className="mx-2 mb-2 rounded-xl border border-volt/30 bg-volt-soft">
      <div className="flex items-center gap-3 px-4 py-2">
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
                {me && <SpeakingAvatar name={me.name} color={me.color} src={me.avatar ?? null} speaking={!!levels?.me} label="You" />}
                {call.group && tiles.length === 0 && chat ? (
                  <GroupAvatar people={chat.members} size="sm" className="ml-1.5" />
                ) : (
                  tiles.slice(0, 4).map((t) => <SpeakingAvatar key={t.identity} name={t.name} color={t.color} src={t.src} speaking={t.speaking} label={t.name} />)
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
        ) : (
          call.state === "ringing" &&
          !open && (
            <Button size="sm" variant="danger" onClick={() => void attempt(() => api.hangUp())}>
              <PhoneOff className="size-4" />
              Cancel
            </Button>
          )
        )}
      </div>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div key="big" {...collapse} className="overflow-hidden">
            <div className="flex flex-col items-center gap-5 px-4 pt-3 pb-5">
              <div className="flex flex-wrap items-start justify-center gap-3">
                {me && (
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
                {tiles.map((t) => (
                  <CallPerson key={t.identity} name={t.name} color={t.color} src={t.src} speaking={t.speaking} label={t.name} muted={t.muted} soundOff={t.soundOff} />
                ))}
              </div>
              <CallControls call={call} big />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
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
    <div className="flex w-24 flex-col items-center gap-2">
      <span className="relative inline-flex">
        <Avatar name={name} color={color} src={src} size="xl" />
        <AnimatePresence>
          {speaking && (
            <motion.span key="talking" {...fade} aria-hidden className="pointer-events-none absolute -inset-[4px] rounded-[30px] ring-[3px] ring-success" />
          )}
        </AnimatePresence>
        <AnimatePresence>
          {(muted || soundOff) && (
            <motion.span
              key="muted"
              {...pop}
              aria-hidden
              className="absolute -right-0.5 -bottom-0.5 flex size-7 items-center justify-center rounded-full bg-danger text-white ring-[3px] ring-[color-mix(in_oklab,var(--color-volt-soft),var(--color-pane))]"
            >
              {soundOff ? <HeadphoneOff className="size-3.5" /> : <MicOff className="size-3.5" />}
            </motion.span>
          )}
        </AnimatePresence>
      </span>
      <p className="w-full truncate text-center text-[13px] font-medium">{name}</p>
      <span className="sr-only">
        {speaking ? `${label} is talking.` : ""} {soundOff ? `${label} turned off sound.` : muted ? `${label} muted the microphone.` : ""}
      </span>
    </div>
  );
}

/** A picture with a green ring while its person talks. */
function SpeakingAvatar({ name, color, src, speaking, label }: { name: string; color: string; src: string | null; speaking: boolean; label: string }) {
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
      <span className="sr-only">{speaking ? `${label} is talking` : ""}</span>
    </span>
  );
}

/** The connection as bars: four for Excellent down to one for Poor. */
export function SignalBars({ quality, className }: { quality: CallQuality | null; className?: string }) {
  const lit = quality ? { excellent: 4, good: 3, fair: 2, poor: 1 }[quality] : 0;
  const tone = quality === "poor" ? "bg-danger" : quality === "fair" ? "bg-warning" : "bg-success";
  return (
    <span aria-hidden className={cn("flex h-3.5 items-end gap-[2px]", className)}>
      {[0.3, 0.55, 0.8, 1].map((h, i) => (
        <span key={i} className={cn("w-[3px] rounded-full", i < lit ? tone : "bg-line-strong")} style={{ height: `${h * 100}%` }} />
      ))}
    </span>
  );
}

/**
 * The call's buttons: your microphone and the call's sound, each with an
 * arrow for its device and volume, and hanging up. Small in the corner,
 * `big` in the big call view (its menus open downwards there).
 */
function CallControls({ call, big = false }: { call: CallInfo; big?: boolean }) {
  const size = big ? "icon" : "icon-sm";
  const off = "bg-danger/15 text-danger hover:bg-danger/25";
  return (
    <div className={cn("flex shrink-0 items-center", big ? "gap-2" : "gap-0.5")}>
      <span className="flex">
        <Button
          variant={big ? "secondary" : "ghost"}
          size={size}
          aria-pressed={!call.microphone}
          aria-label={call.microphone ? "Mute microphone" : "Unmute microphone"}
          data-tooltip={call.microphone ? "Mute microphone" : "Unmute microphone"}
          className={cn("rounded-r-none", !call.microphone && off)}
          onClick={() => void attempt(() => api.setMicrophone(!call.microphone))}
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.span key={call.microphone ? "on" : "off"} {...fade} className="inline-flex">
              {call.microphone ? <Mic /> : <MicOff />}
            </motion.span>
          </AnimatePresence>
        </Button>
        <AudioMenu kind="microphone" above={!big} big={big} />
      </span>
      <span className="flex">
        <Button
          variant={big ? "secondary" : "ghost"}
          size={size}
          aria-pressed={call.deafened}
          aria-label={call.deafened ? "Turn on sound" : "Turn off sound"}
          data-tooltip={call.deafened ? "Turn on sound" : "Turn off sound"}
          className={cn("rounded-r-none", call.deafened && off)}
          onClick={() => void attempt(() => api.setDeafened(!call.deafened))}
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.span key={call.deafened ? "off" : "on"} {...fade} className="inline-flex">
              {call.deafened ? <HeadphoneOff /> : <Headphones />}
            </motion.span>
          </AnimatePresence>
        </Button>
        <AudioMenu kind="speaker" above={!big} big={big} />
      </span>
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
  const [details, setDetails] = useState(false);
  const show = !!call && !(call.state === "ringing" && !call.outgoing);
  return (
    <AnimatePresence initial={false}>
      {show && call && (
        <motion.div key="dock" {...collapse} className="overflow-hidden border-t border-line">
          <div className="flex items-center gap-2.5 px-3 py-2.5">
            <button
              type="button"
              onClick={() => setDetails(true)}
              disabled={call.state !== "active"}
              aria-label={`Call details. ${signalText(call)}`}
              data-tooltip={signalText(call)}
              className="flex size-7 shrink-0 items-center justify-center rounded-lg hover:bg-hover disabled:hover:bg-transparent"
            >
              <SignalBars quality={call.quality} />
            </button>
            <div className="min-w-0 flex-1">
              <p className={cn("truncate text-[12.5px] leading-tight font-medium", call.state === "active" ? "text-success" : "text-fg")}>
                {call.state === "active" ? "In a call" : call.state === "connecting" ? "Connecting…" : "Calling…"}
              </p>
              <DockLine call={call} />
            </div>
            <CallControls call={call} />
          </div>
          <CallDetailsDialog open={details} onClose={() => setDetails(false)} call={call} />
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

/** "Excellent · 18 ms · Direct", for the bars' tooltip. */
function signalText(call: CallInfo): string {
  if (call.state !== "active") return "Connecting…";
  return [
    call.quality ? QUALITY_TEXT[call.quality] : "Checking the connection",
    call.rttMs != null ? `${call.rttMs} ms` : null,
    call.direct == null ? null : call.direct ? "Direct" : "Through a relay",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What the call is doing: ringing, the timer, and how it's connected. */
function CallLine({ call, callerName }: { call: CallInfo; callerName?: string }) {
  const now = useNow(call.state === "active");
  if (call.problem) return <p className="truncate text-[11.5px] text-danger">{call.problem}</p>;
  if (call.state === "ringing") {
    return <p className="truncate text-[11.5px] text-muted">{call.outgoing ? "Ringing…" : call.group ? `${callerName ?? "Someone"} is calling` : "Calling you"}</p>;
  }
  if (call.state === "connecting" || call.answeredAt == null) return <p className="text-[11.5px] text-muted">Connecting…</p>;
  return (
    <p className="flex items-center gap-1 text-[11.5px] text-muted">
      <span className="tabular-nums">{callClock(now - call.answeredAt)}</span>
      {call.group && (
        <>
          <span aria-hidden>·</span>
          <span>{call.people.length + 1} in the call</span>
        </>
      )}
      {call.direct != null && (
        <>
          <span aria-hidden>·</span>
          <AnimatePresence mode="wait" initial={false}>
            <motion.span
              key={call.direct ? "direct" : "relay"}
              {...fade}
              data-tooltip={call.rttMs != null ? `Round trip ${call.rttMs} ms` : undefined}
              data-tooltip-side="bottom"
            >
              {call.direct ? "Direct" : "Through a relay"}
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

/**
 * The call's sounds on this device: ringback while your call rings them,
 * then connected, ended, no answer, declined or busy, or dropped (the
 * connection was lost; the app doesn't reconnect a call, so there's no
 * Reconnecting), and a click for muting or turning sound off. `playSound`
 * decides whether each plays (your settings, Do not disturb).
 */
function useCallSounds(call: CallInfo | null) {
  const before = useRef<CallInfo | null>(null);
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
    if (!was && !call) return;
    if (was && call && was.id === call.id) {
      if (was.state !== "active" && call.state === "active") void playSound("callConnected");
      else if (call.state === "active" && !call.deafened && !was.deafened && was.microphone !== call.microphone) void playSound(call.microphone ? "unmute" : "mute");
      if (call.state === "active" && was.deafened !== call.deafened) void playSound(call.deafened ? "deafen" : "undeafen");
      return;
    }
    // A call ended (or another took its place).
    if (was && (!call || call.id !== was.id)) {
      const sound = callEndSound(was, trouble.current.get(was.id));
      trouble.current.delete(was.id);
      if (sound) void playSound(sound);
    }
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

/**
 * The microphones and speakers there are, which ones calls use and how
 * loud, with ways to change them. Changes apply to a call straight away.
 * Used by the call's menus and by Settings › Sounds.
 */
export function useCallAudio(enabled = true) {
  const qc = useQueryClient();
  // Listed fresh each time: headphones come and go.
  const devices = useQuery({ queryKey: ["call-devices"], queryFn: () => api.callDevices(), enabled, staleTime: 0 });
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
 * The arrow joined to the microphone or sound button: which device the
 * call uses, how loud, your microphone's level, and a way to Settings.
 */
function AudioMenu({ kind, above = false, big = false }: { kind: CallDeviceKind; above?: boolean; big?: boolean }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number } | null>(null);
  const ref = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const { devices, choose, setVolume } = useCallAudio(open);
  const levels = useCallLevels(open && kind === "microphone");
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
    const r = ref.current?.getBoundingClientRect();
    if (r) {
      // Centred on the arrow, kept on screen.
      const left = Math.min(Math.max(8, r.left + r.width / 2 - WIDTH / 2), window.innerWidth - WIDTH - 8);
      setPos(above ? { bottom: window.innerHeight - r.top + 6, left } : { top: r.bottom + 6, left });
    }
    setPicking(false);
    setOpen((o) => !o);
  };

  const d = devices.data;
  const list = d ? (kind === "microphone" ? d.microphones : d.speakers) : [];
  const chosen = d ? (kind === "microphone" ? d.microphone : d.speaker) : null;
  const system = d ? (kind === "microphone" ? d.systemMicrophone : d.systemSpeaker) : null;
  const chosenName = (chosen != null && list.find((x) => x.id === chosen)?.name) || "Same as the system";
  const volume = d ? (kind === "microphone" ? d.microphoneVolume : d.speakerVolume) : 100;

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
          {open && pos && (
            <motion.div
              {...(above ? popUp : popDown)}
              ref={menuRef}
              role="menu"
              aria-label={text.menu}
              style={{ position: "fixed", ...pos, width: WIDTH, transformOrigin: above ? "bottom center" : "top center" }}
              className="z-50 rounded-xl border border-line bg-pane p-1.5 shadow-pane"
            >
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
                      <LevelMeter db={levels?.microphoneDb ?? null} />
                    </div>
                  )}
                </>
              ) : devices.error ? (
                <p className="px-2.5 py-2 text-[12.5px] text-danger">{errorMessage(devices.error)}</p>
              ) : (
                <div className="flex justify-center py-4">
                  <Spinner />
                </div>
              )}
              {choose.error && <p className="px-2.5 pt-1 pb-1.5 text-[12px] text-danger">{errorMessage(choose.error)}</p>}
              <div className="my-1.5 h-px bg-line" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  void navigate({ to: "/settings", hash: "sounds" });
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-hover"
              >
                <Settings className="size-4 text-muted" />
                Sound settings
              </button>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}

/** A call volume from 0 to 200%: 100 is as it comes. */
export function CallVolume({
  label,
  value,
  onChange,
  bare = false,
  className,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  /** Leave the label to the row it's in (it's still read out). */
  bare?: boolean;
  className?: string;
}) {
  return (
    <label className={cn("block", className)}>
      <span className="mb-1.5 flex items-baseline justify-between">
        <span className={cn("text-[13px] font-medium", bare && "sr-only")}>{label}</span>
        <span className="ml-auto text-[12px] text-muted tabular-nums">{value}%</span>
      </span>
      <input
        type="range"
        min={0}
        max={200}
        step={5}
        value={value}
        aria-valuetext={`${value}%`}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-[var(--color-volt)]"
      />
    </label>
  );
}

const METER_BARS = 28;
/** The quietest level the meter shows, in dB. */
const METER_FLOOR_DB = -60;

/** Your microphone's level as a row of bars, so you can see it hears you. */
function LevelMeter({ db }: { db: number | null }) {
  const fraction = db == null ? 0 : Math.min(1, Math.max(0, (db - METER_FLOOR_DB) / -METER_FLOOR_DB));
  const lit = Math.round(fraction * METER_BARS);
  return (
    <div role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)} className="flex h-4 items-stretch gap-[3px]">
      {Array.from({ length: METER_BARS }, (_, i) => (
        <span key={i} className={cn("flex-1 rounded-full", i < lit ? "bg-success" : "bg-line-strong")} />
      ))}
    </div>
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

/** Call details: how the connection is doing, the last minute as graphs, and the numbers behind it. */
function CallDetailsDialog({ open, onClose, call }: { open: boolean; onClose: () => void; call: CallInfo }) {
  const samples = useCallHistory((s) => s.samples);
  const s = useLatestCallStats();
  const find = useCallPeople(call.chatId);
  const times = samples.map((x) => x.at);
  const description = call.group ? `Your call in ${call.friendName}, updated every second.` : `Your call with ${call.friendName}, updated every second.`;
  return (
    <Dialog open={open} onClose={onClose} title="Call details" description={description} className="max-w-3xl">
      {!s ? (
        <p className="text-[13px] text-muted">Gathering call details…</p>
      ) : (
        <div className="flex flex-col gap-5 text-left">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line bg-surface px-4 py-3">
            <span className="flex items-center gap-2">
              <SignalBars quality={s.quality} />
              <span className="font-medium">{s.quality ? QUALITY_TEXT[s.quality] : "Checking"}</span>
            </span>
            <span className="text-[13px] text-muted">
              {s.direct == null ? "Connecting…" : s.direct ? "Direct" : "Through a relay"}
              {s.rttMs != null && ` · ${s.rttMs} ms`}
              {` · ${s.bitrateKbps} kbps voice`}
            </span>
            <span className="ml-auto text-[12px] text-faint">The voice's quality follows the connection.</span>
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <LineChart title="Latency" unit="ms" times={times} series={[{ label: "Round trip", values: samples.map((x) => x.stats.rttMs) }]} />
            <LineChart
              title="Data"
              unit="kbps"
              times={times}
              digits={1}
              series={[
                { label: "Sending", values: samples.map((x) => x.stats.sendKbps) },
                { label: "Receiving", values: samples.map((x) => x.stats.receiveKbps) },
              ]}
            />
          </div>
          {call.group && s.connections.length > 0 && <ConnectionList rows={s.connections} name={(id) => find(id)?.name ?? "Someone"} />}
          <div className="grid gap-3 sm:grid-cols-3">
            {detailGroups(s).map((g) => (
              <section key={g.title} className="rounded-xl border border-line bg-surface px-3.5 py-3">
                <h4 className="mb-2 text-[12px] font-medium tracking-wide text-muted uppercase">{g.title}</h4>
                <dl className="flex flex-col gap-1.5 text-[12.5px]">
                  {g.rows.map(([label, value]) => (
                    <div key={label} className="flex min-w-0 items-baseline justify-between gap-3">
                      <dt className="shrink-0 text-muted">{label}</dt>
                      <dd className="truncate font-mono text-fg tabular-nums" title={value}>
                        {value}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** Call details of a group call: one row for each connection, to each person in it. */
function ConnectionList({ rows, name }: { rows: ConnectionStats[]; name: (identity: string) => string }) {
  return (
    <section className="rounded-xl border border-line bg-surface px-3.5 py-3">
      <h4 className="mb-2 text-[12px] font-medium tracking-wide text-muted uppercase">Connections</h4>
      <ul className="flex flex-col gap-2">
        {rows.map((c) => {
          const line = connectionLine(c);
          return (
            <li key={c.identity} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12.5px]">
              <SignalBars quality={c.quality} />
              <span className="min-w-0 flex-1 basis-32 truncate font-medium">{name(c.identity)}</span>
              <span className="text-muted tabular-nums">{line.route}</span>
              <span className="font-mono text-faint tabular-nums">{line.numbers}</span>
              <span className="sr-only">{c.quality ? QUALITY_TEXT[c.quality] : "Checking the connection"}</span>
            </li>
          );
        })}
      </ul>
    </section>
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
