/**
 * The bottom left corner during any call, on every screen with a list
 * beside it: what you're sharing (or the game you could share), who or
 * which channel you're with, leaving, and the call's controls.
 */
import { useNavigate } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { useState, type ReactNode } from "react";
import { Gamepad2, MonitorUp, TriangleAlert, WifiOff, X } from "@selfchat/ui/icons";
import { Avatar, Button, Shimmer, cn, collapse } from "@selfchat/ui";
import { type CallInfo } from "../core/api";
import { useCallPlace, useCallShownAt } from "../core/call-places";
import { findChannel, inVoiceChannel } from "../core/communities";
import { useGame } from "../core/game-detection";
import { useCall } from "../core/queries";
import { useMyVideo, useScreenShare } from "../core/video";
import { useWatching, watchCamera, watchToo } from "../core/watching";
import { LiveBadge } from "./game-activity";
import { CAN_DO_VIDEO } from "../lib/video-codec";
import { SignalBars } from "./audio-controls";
import { CallControls, TalkHint, callClock, useSignalText, useCallNotice, LeaveButton, useCallPeople, useNow, useQualityNotice } from "./call";
import { StreamVolume } from "./call-stage";
import { CallDetailsDialog } from "./call-details-dialog";
import { CAN_SHARE_SCREEN, shareGame, useShareLine } from "./share-screen";

/**
 * The call's corner, over your own card. Mount where the card is; it shows
 * only during a call, not while one rings you (the bar at the top asks).
 */
export function CallDock() {
  const call = useCall().data ?? null;
  const find = useCallPeople(call?.chatId);
  const [details, setDetails] = useState(false);
  const show = !!call && !(call.state === "ringing" && !call.outgoing);
  useCallPlace("corner", show);
  return (
    <AnimatePresence initial={false}>
      {show && call && (
        <motion.div key="dock" {...collapse} className="shrink-0 overflow-hidden border-t border-line">
          <Corner call={call} onDetails={() => setDetails(true)} />
          <CallDetailsDialog open={details} onClose={() => setDetails(false)} call={call} find={find} />
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Finds the name of someone in this call. */
export function useCallNames(call: CallInfo) {
  const find = useCallPeople(call.chatId);
  const members = findChannel(call.chatId)?.community.members;
  return (id: string) => members?.find((m) => m.id === id)?.name ?? find(id)?.name ?? "Someone";
}

/** What's wrong with the call, when something is: what didn't work, or a poor connection. */
export function CallNotices({ call, className }: { call: CallInfo; className?: string }) {
  const name = useCallNames(call);
  const quality = useQualityNotice(call, name);
  const slow = useMyVideo((s) => Object.values(s.sending).some((v) => v?.struggling));
  const videoError = useMyVideo((s) => s.error);
  const notice = useCallNotice();
  const trouble = quality ?? (slow && call.state === "active" ? "Your connection is slow, so your video is sent at a lower quality." : null);
  const bad = call.problem ?? videoError ?? notice.text;
  return (
    <AnimatePresence initial={false}>
      {bad ? (
        <motion.div key="bad" {...collapse} className="shrink-0 overflow-hidden">
          <p role="alert" className={cn("flex items-start gap-2 rounded-lg bg-danger/10 px-2.5 py-2 text-[12px]", className)}>
            <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-danger" />
            <span className="min-w-0 flex-1">{bad}</span>
            {!call.problem && (
              <button
                type="button"
                aria-label="Dismiss"
                className="text-muted hover:text-fg"
                onClick={() => {
                  useMyVideo.getState().set({ error: null });
                  notice.clear();
                }}
              >
                <X className="size-3.5" />
              </button>
            )}
          </p>
        </motion.div>
      ) : trouble ? (
        <motion.div key="trouble" {...collapse} className="shrink-0 overflow-hidden">
          <p role="status" className={cn("flex items-start gap-2 rounded-lg bg-warning/10 px-2.5 py-2 text-[12px]", className)}>
            <WifiOff aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning" />
            {trouble}
          </p>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

/** Goes to the call: its voice channel, or its chat. */
export function useGoToCall(call: CallInfo) {
  const navigate = useNavigate();
  return () => {
    const found = findChannel(call.chatId);
    if (found) void navigate({ to: "/communities/$communityId/$channelId", params: { communityId: found.community.id, channelId: found.channel.id } });
    else if (!inVoiceChannel(call)) void navigate({ to: "/direct/$chatId", params: { chatId: call.chatId } });
  };
}

/** "In voice", "In a call", "Calling…", with how long it's been. */
export function CallDoing({ call }: { call: CallInfo }) {
  const now = useNow(call.state === "active");
  const doing = call.reconnecting
    ? "Reconnecting…"
    : call.state === "active"
      ? inVoiceChannel(call)
        ? "In voice"
        : "In a call"
      : call.state === "connecting"
        ? "Connecting…"
        : "Calling…";
  return (
    <span className={cn("flex items-baseline gap-1.5 text-[13px] leading-tight font-medium", call.reconnecting ? "text-warning" : call.state === "active" ? "text-success" : "text-fg")}>
      <span className="truncate">
        <Shimmer active={call.reconnecting || call.state !== "active"}>{doing}</Shimmer>
      </span>
      {call.state === "active" && call.answeredAt != null && <span className="text-[11.5px] font-normal text-muted tabular-nums">{callClock(now - call.answeredAt)}</span>}
    </span>
  );
}

/**
 * Who's sharing a screen or has their camera on, while the call itself is on
 * another page: a row each, with Watch. Streams you watch are in the small
 * player instead (stream-player.tsx).
 */
function VideoNews({ call, onShow }: { call: CallInfo; onShow: () => void }) {
  const name = useCallNames(call);
  const find = useCallPeople(call.chatId);
  const members = findChannel(call.chatId)?.community.members;
  const watching = useWatching((w) => w.streams);
  const rows =
    call.state === "active"
      ? call.people.flatMap((p) => (p.screen && !watching.includes(p.identity) ? [{ id: p.identity, screen: true }] : p.camera && !p.screen ? [{ id: p.identity, screen: false }] : [])).slice(0, 3)
      : [];
  return (
    <AnimatePresence initial={false}>
      {rows.map(({ id, screen }) => {
        const who = name(id);
        const color = members?.find((m) => m.id === id)?.color ?? find(id)?.color ?? "#6c7168";
        return (
          <motion.div key={`${id}:${screen}`} {...collapse} className="overflow-hidden">
            <div role="status" className="flex items-center gap-2.5 border-b border-line px-2.5 py-2">
              <span className="relative shrink-0">
                <Avatar name={who} color={color} src={find(id)?.avatar ?? null} size="sm" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] leading-tight font-medium">{who}</span>
                <span className="flex items-center gap-1.5 truncate text-[11.5px] leading-tight text-muted">
                  {screen ? (
                    <>
                      <LiveBadge small /> Sharing their screen
                    </>
                  ) : (
                    "Camera on"
                  )}
                </span>
              </span>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  if (screen) watchToo(id);
                  else watchCamera(id);
                  onShow();
                }}
              >
                {screen ? "Watch" : "Show"}
              </Button>
            </div>
          </motion.div>
        );
      })}
    </AnimatePresence>
  );
}

function Corner({ call, onDetails }: { call: CallInfo; onDetails: () => void }) {
  const found = findChannel(call.chatId);
  // The call itself is on screen, so there's no news to tell.
  const viewOpen = useCallShownAt("view");
  const go = useGoToCall(call);
  const signal = useSignalText(call);
  return (
    <div className="flex flex-col">
      <CallNotices call={call} className="mx-2.5 mt-2.5" />
      {!viewOpen && <VideoNews call={call} onShow={go} />}
      <Playing call={call} />
      <div className="flex items-center gap-1.5 px-2.5 pt-2.5">
        <button
          type="button"
          onClick={onDetails}
          disabled={call.state !== "active"}
          aria-label={`Call details. ${signal}`}
          data-tooltip={signal}
          className="flex size-8 shrink-0 items-center justify-center rounded-lg hover:bg-hover disabled:hover:bg-transparent"
        >
          <SignalBars quality={call.reconnecting ? null : call.quality} />
        </button>
        <button type="button" aria-label={`Go to ${call.friendName}`} className="min-w-0 flex-1 text-left" onClick={go}>
          <CallDoing call={call} />
          <span className="block truncate text-[11.5px] leading-tight text-muted">
            {found ? `${found.channel.name} · ${found.community.name}` : call.friendName}
          </span>
        </button>
        <LeaveButton call={call} />
      </div>
      <div className="px-2.5 pt-2 pb-2.5">
        <CallControls call={call} fill />
      </div>
      <TalkHint className="-mt-1 px-3 pb-2" />
    </div>
  );
}

/** What you're sharing (the lit button under it stops), or the game that's running, with a way to share it. */
function Playing({ call }: { call: CallInfo }) {
  const share = useScreenShare();
  const game = useGame((s) => s.running);
  const line = useShareLine();
  const canShare = CAN_DO_VIDEO && CAN_SHARE_SCREEN && call.state === "active" && (!inVoiceChannel(call) || !!call.games);
  return (
    <AnimatePresence initial={false} mode="popLayout">
      {share.stream ? (
        <motion.div key="sharing" {...collapse} className="overflow-hidden">
          <PlayingRow
            icon={share.icon}
            fallback={<MonitorUp />}
            title={share.what ?? "Your screen"}
            detail={
              <span className="text-volt-text">
                Live · {line}
                {share.withAudio && " · with sound"}
              </span>
            }
          />
          {share.withAudio && (
            <div className="flex items-center gap-2 border-b border-line py-1.5 pr-1 pl-3">
              <span className="shrink-0 text-[12px] text-muted">Stream volume</span>
              <StreamVolume person={{ id: "me", name: "", you: true }} className="min-w-0 flex-1 bg-transparent pr-1 text-muted" />
            </div>
          )}
        </motion.div>
      ) : game ? (
        <motion.div key="game" {...collapse} className="overflow-hidden">
          <PlayingRow icon={game.icon} fallback={<Gamepad2 />} title={game.name} detail="Running now">
            {canShare && (
              <Button size="sm" variant="primary" aria-label={`Share ${game.name}`} data-tooltip={`Share ${game.name}`} onClick={() => void shareGame(game)}>
                <MonitorUp />
                Share
              </Button>
            )}
          </PlayingRow>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

function PlayingRow({ icon, fallback, title, detail, children }: { icon?: string | null; fallback: ReactNode; title: string; detail: ReactNode; children?: ReactNode }) {
  return (
    <div role="status" className="flex items-center gap-2 border-b border-line px-2.5 py-2.5">
      <span className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-surface-2 text-muted [&_svg]:size-4">
        {icon ? <img src={icon} alt="" className="size-6" /> : fallback}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] leading-tight font-medium">{title}</span>
        <span className="block truncate text-[11.5px] leading-tight text-muted">{detail}</span>
      </span>
      {children}
    </div>
  );
}
