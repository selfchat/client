/**
 * Calls on screen: the bar under the title bar while a call rings or runs,
 * the ringtone and notification for a call ringing this device, and the
 * call records in a chat.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronUp, HeadphoneOff, Headphones, Mic, MicOff, Phone, PhoneIncoming, PhoneMissed, PhoneOff, PhoneOutgoing } from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import { sendNotification } from "@tauri-apps/plugin-notification";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { Avatar, Button, Dialog, Spinner, arrive, cn, collapse, fade, popDown, popUp } from "@selfchat/ui";
import {
  api,
  errorMessage,
  type CallDevice,
  type CallDeviceKind,
  type CallDevices,
  type CallInfo,
  type CallQuality,
  type Message,
} from "../core/api";
import { useAppState, useCall, useContacts } from "../core/queries";
import { useCallHistory, useCallSampling, useLatestCallStats } from "../lib/call-history";
import { LineChart } from "./line-chart";
import { canNotify, isDnd } from "../core/presence";
import { detailGroups, QUALITY_TEXT } from "../lib/call-details";
import { startRinging } from "../core/sounds";

/** A short note about a call that ended before it showed, like "Bob can't take a call right now." */
const useNotice = create<{ text: string | null; set: (text: string | null) => void }>((set) => ({
  text: null,
  set: (text) => set({ text }),
}));

const NOTICE_FOR_MS = 6000;

/** Calls the friend in a direct chat. Problems show in the call bar. */
export async function startCall(chatId: string) {
  useNotice.getState().set(null);
  try {
    await api.startCall(chatId);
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
  useIncomingRing(call);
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

/** Who's talking, checked a few times a second while the call is live. */
function useCallLevels(live: boolean) {
  return useQuery({ queryKey: ["call-levels"], queryFn: () => api.callLevels(), enabled: live, refetchInterval: live ? 150 : false }).data;
}

/**
 * The strip across the top while a call rings or runs: both of you, with a
 * green ring around whoever's talking. Answering and declining happen here;
 * the call's controls live in the corner (`CallDock`).
 */
function CallPanel({ call }: { call: CallInfo }) {
  const navigate = useNavigate();
  const friend = useContacts().data?.find((c) => c.identityId === call.friendId);
  const me = useAppState().data?.profile;
  const ringingMe = !call.outgoing && call.state === "ringing";
  const live = call.state === "active";
  const levels = useCallLevels(live);
  return (
    <div className="mx-2 mb-2 flex items-center gap-3 rounded-xl border border-volt/30 bg-volt-soft px-4 py-2">
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
        onClick={() => void navigate({ to: "/direct/$chatId", params: { chatId: call.chatId } })}
      >
        <span className="flex -space-x-1.5">
          {me && <SpeakingAvatar name={me.name} color={me.color} src={me.avatar ?? null} speaking={!!levels?.me} label="You" />}
          <SpeakingAvatar name={call.friendName} color={friend?.color ?? "#6c7168"} src={friend?.avatar ?? null} speaking={!!levels?.them} label={call.friendName} />
        </span>
        <div className="min-w-0">
          <p className="truncate text-[13px] font-medium">{call.friendName}</p>
          <CallLine call={call} />
        </div>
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
        call.state === "ringing" && (
          <Button size="sm" variant="danger" onClick={() => void attempt(() => api.hangUp())}>
            <PhoneOff className="size-4" />
            Cancel
          </Button>
        )
      )}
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
 * The call's controls, in the corner over your own card: the connection
 * (bars; hover for the latency, click for Call details), who you're with,
 * your microphone (with an arrow to pick it and the speaker), the call's
 * sound, and hanging up. Mount where
 * the card is; it shows only during a call.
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
            <div className="flex shrink-0 items-center gap-0.5">
              <span className="flex">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-pressed={!call.microphone}
                aria-label={call.microphone ? "Mute microphone" : "Unmute microphone"}
                data-tooltip={call.microphone ? "Mute microphone" : "Unmute microphone"}
                className={cn("rounded-r-none", !call.microphone && "bg-danger/15 text-danger hover:bg-danger/25")}
                onClick={() => void attempt(() => api.setMicrophone(!call.microphone))}
              >
                <AnimatePresence mode="wait" initial={false}>
                  <motion.span key={call.microphone ? "on" : "off"} {...fade} className="inline-flex">
                    {call.microphone ? <Mic /> : <MicOff />}
                  </motion.span>
                </AnimatePresence>
              </Button>
              <DeviceMenu above />
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-pressed={call.deafened}
                aria-label={call.deafened ? "Turn on sound" : "Turn off sound"}
                data-tooltip={call.deafened ? "Turn on sound" : "Turn off sound"}
                className={cn(call.deafened && "bg-danger/15 text-danger hover:bg-danger/25")}
                onClick={() => void attempt(() => api.setDeafened(!call.deafened))}
              >
                <AnimatePresence mode="wait" initial={false}>
                  <motion.span key={call.deafened ? "off" : "on"} {...fade} className="inline-flex">
                    {call.deafened ? <HeadphoneOff /> : <Headphones />}
                  </motion.span>
                </AnimatePresence>
              </Button>
              <Button size="icon-sm" variant="danger" className="ml-1" aria-label="Hang up" data-tooltip="Hang up" onClick={() => void attempt(() => api.hangUp())}>
                <PhoneOff className="size-4" />
              </Button>
            </div>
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
function CallLine({ call }: { call: CallInfo }) {
  const now = useNow(call.state === "active");
  if (call.problem) return <p className="truncate text-[11.5px] text-danger">{call.problem}</p>;
  if (call.state === "ringing") {
    return <p className="text-[11.5px] text-muted">{call.outgoing ? "Ringing…" : "Calling you"}</p>;
  }
  if (call.state === "connecting" || call.answeredAt == null) return <p className="text-[11.5px] text-muted">Connecting…</p>;
  return (
    <p className="flex items-center gap-1 text-[11.5px] text-muted">
      <span className="tabular-nums">{callClock(now - call.answeredAt)}</span>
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

/** Rings while a call rings this device, and says so if the window isn't in front. */
function useIncomingRing(call: CallInfo | null) {
  const ringing = call && !call.outgoing && call.state === "ringing" ? call : null;
  const id = ringing?.id;
  const name = ringing?.friendName;
  const chatId = ringing?.chatId;
  useEffect(() => {
    if (!id) return;
    const stop = startRinging();
    if (isTauri() && !document.hasFocus()) {
      void (async () => {
        if (await isDnd()) return;
        void api.requestAttention().catch(() => {});
        if (await canNotify()) sendNotification({ title: name ?? "Call", body: "Calling you", extra: { chatId } });
      })();
    }
    return stop;
  }, [id, name, chatId]);
}

/** A call that ended, in its chat. */
export function CallRow({ m, fresh, canCall }: { m: Message; fresh?: boolean; canCall: boolean }) {
  const call = m.call;
  if (!call) return null;
  const missed = call.outcome !== "answered";
  const Icon = missed && !m.mine ? PhoneMissed : m.mine ? PhoneOutgoing : PhoneIncoming;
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

/** Picks the microphone and speaker for calls. Changes apply to the call straight away. */
function DeviceMenu({ above = false }: { above?: boolean }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left?: number; right?: number } | null>(null);
  const ref = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const qc = useQueryClient();
  // Listed fresh each time it opens: headphones come and go.
  const devices = useQuery({ queryKey: ["call-devices"], queryFn: () => api.callDevices(), enabled: open, staleTime: 0 });
  const choose = useMutation({
    mutationFn: ({ kind, id }: { kind: CallDeviceKind; id: string | null }) => api.setCallDevice(kind, id),
    onSuccess: (d) => qc.setQueryData(["call-devices"], d),
  });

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

  const toggle = () => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setPos(above ? { bottom: window.innerHeight - r.top + 6, left: r.left } : { top: r.bottom + 6, right: window.innerWidth - r.right });
    setOpen((o) => !o);
  };

  return (
    <>
      <Button
        ref={ref}
        variant="ghost"
        size="icon-sm"
        aria-label="Microphone and speaker"
        aria-expanded={open}
        aria-haspopup="menu"
        data-tooltip="Microphone and speaker"
        data-tooltip-side={above ? undefined : "bottom"}
        className="w-4 rounded-l-none text-muted"
        onClick={toggle}
      >
        <ChevronUp className={cn("size-3.5!", !above && "rotate-180")} />
      </Button>
      {createPortal(
        <AnimatePresence>
          {open && pos && (
            <motion.div
              {...(above ? popUp : popDown)}
              ref={menuRef}
              role="menu"
              aria-label="Microphone and speaker"
              style={{ position: "fixed", ...pos, transformOrigin: above ? "bottom left" : "top right" }}
              className="z-50 w-[300px] rounded-xl border border-line bg-pane p-1.5 shadow-pane"
            >
              {devices.data ? (
                <>
                  <DeviceList
                    title="Microphone"
                    devices={devices.data.microphones}
                    chosen={devices.data.microphone}
                    system={devices.data.systemMicrophone}
                    onChoose={(id) => choose.mutate({ kind: "microphone", id })}
                  />
                  <div className="my-1.5 h-px bg-line" />
                  <DeviceList
                    title="Speaker"
                    devices={devices.data.speakers}
                    chosen={devices.data.speaker}
                    system={devices.data.systemSpeaker}
                    onChoose={(id) => choose.mutate({ kind: "speaker", id })}
                  />
                </>
              ) : devices.error ? (
                <p className="px-2.5 py-2 text-[12.5px] text-danger">{errorMessage(devices.error)}</p>
              ) : (
                <div className="flex justify-center py-4">
                  <Spinner />
                </div>
              )}
              {choose.error && <p className="px-2.5 pt-1 pb-1.5 text-[12px] text-danger">{errorMessage(choose.error)}</p>}
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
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
      <p className="px-2.5 pt-1 pb-1 text-[11.5px] font-medium text-faint">{title}</p>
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
  const times = samples.map((x) => x.at);
  return (
    <Dialog open={open} onClose={onClose} title="Call details" description={`Your call with ${call.friendName}, updated every second.`} className="max-w-3xl">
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
