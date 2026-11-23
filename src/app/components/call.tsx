/**
 * Calls on screen: the bar under the title bar while a call rings or runs,
 * the ringtone and notification for a call ringing this device, and the
 * call records in a chat.
 */
import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { Mic, MicOff, Phone, PhoneIncoming, PhoneMissed, PhoneOff, PhoneOutgoing } from "lucide-react";
import { isTauri } from "@tauri-apps/api/core";
import { sendNotification } from "@tauri-apps/plugin-notification";
import { create } from "zustand";
import { Avatar, Button, arrive, collapse, fade } from "@selfchat/ui";
import { api, errorMessage, type CallInfo, type Message } from "../core/api";
import { useCall, useContacts } from "../core/queries";
import { canNotify, isDnd } from "../core/presence";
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

function CallPanel({ call }: { call: CallInfo }) {
  const navigate = useNavigate();
  const friend = useContacts().data?.find((c) => c.identityId === call.friendId);
  const ringingMe = !call.outgoing && call.state === "ringing";
  return (
    <div className="mx-2 mb-2 flex items-center gap-3 rounded-xl border border-volt/30 bg-volt-soft px-4 py-2">
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
        onClick={() => void navigate({ to: "/direct/$chatId", params: { chatId: call.chatId } })}
      >
        <Avatar name={call.friendName} color={friend?.color ?? "#6c7168"} src={friend?.avatar ?? null} size="sm" />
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
        <>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-pressed={!call.microphone}
            aria-label={call.microphone ? "Turn off microphone" : "Turn on microphone"}
            data-tooltip={call.microphone ? "Turn off microphone" : "Turn on microphone"}
            data-tooltip-side="bottom"
            onClick={() => void attempt(() => api.setMicrophone(!call.microphone))}
          >
            <AnimatePresence mode="wait" initial={false}>
              <motion.span key={call.microphone ? "on" : "off"} {...fade} className="inline-flex">
                {call.microphone ? <Mic /> : <MicOff className="text-danger" />}
              </motion.span>
            </AnimatePresence>
          </Button>
          <Button size="sm" variant="danger" onClick={() => void attempt(() => api.hangUp())}>
            <PhoneOff className="size-4" />
            Hang up
          </Button>
        </>
      )}
    </div>
  );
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
