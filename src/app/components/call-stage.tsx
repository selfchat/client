/**
 * A call on screen, the same for voice channels, groups and friends: a tile
 * for each person in it and for each shared screen, as big as the space
 * allows. Click a screen or a camera to watch it large with everyone under
 * it, and again to go back. Watch several screens at once, side by side or
 * one large with the others under it; × stops watching one. The call's
 * buttons are along the bottom.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { ChevronDown, ChevronUp, LayoutGrid, Maximize, Maximize2, MicOff, MonitorUp, MonitorX, UserPlus, Users, Video, Volume2, VolumeOff, X } from "@selfchat/ui/icons";
import { Avatar, Button, Shimmer, SpeakingRing, cn, collapse, fade, pop, spring } from "@selfchat/ui";
import type { CallInfo, CallQuality, ChatSummary } from "../core/api";
import { may, type Channel, type Community } from "../core/communities";
import { useCall, useProfile } from "../core/queries";
import { stopScreenShare, useMyVideo, useScreenShare, useShowingTracks } from "../core/video";
import { focusOn, stopWatching, stopWatchingAll, useWatching, watchCamera, watchedOf, watchOnly, watchToo } from "../core/watching";
import { QUALITY_TEXT } from "../lib/call-details";
import { menuAtButton, type MenuPoint } from "../lib/menu-point";
import { tileGrid } from "../lib/tile-grid";
import type { VideoTrackName } from "../lib/video-frame";
import { streamKey, usePersonVolumes } from "../core/voice";
import { useCallPlace, useCallShownAt } from "../core/call-places";
import { SignalBars } from "./audio-controls";
import { CallControls, FullScreen, MyScreenPreview, PersonVideo, TalkHint, useCallLevels, useCallPeople, useShowPeople } from "./call";
import { SelfView } from "./camera";
import { useCommunityAction } from "./community-dialogs";
import { useVoicePersonMenu, type VoicePerson } from "./community-voice";
import { GameDetails, LiveBadge } from "./game-activity";
import { useProfileTrigger } from "./profile-card";
import { useShareLine } from "./share-screen";
import { CallNotices } from "./call-dock";
import { PersonVolume, type VolumeTarget } from "./person-volume";

/** Someone in a call, as their tile shows them. */
export interface StagePerson extends VoicePerson {
  /** Their camera is on (their video may not have arrived yet). */
  camera?: boolean;
  reconnecting?: boolean;
  /** How their connection is, with their volume behind it, in a group call. */
  quality?: CallQuality | null;
  /** Not in the call yet: "Ringing…". */
  note?: string;
}

interface StageMenu {
  open: (at: MenuPoint, person: StagePerson) => void;
  source?: ReturnType<typeof useVoicePersonMenu>["source"];
  /** Opens someone's volume, from their connection's bars. */
  volume?: (person: StagePerson, x: number, y: number) => void;
}

/** Goes to the voice channel and shows this person's shared screen large, with any others you're watching. */
export function useWatchStream(community: Community, channel: Channel) {
  const navigate = useNavigate();
  return (person: string) => {
    watchToo(person);
    void navigate({ to: "/communities/$communityId/$channelId", params: { communityId: community.id, channelId: channel.id } });
  };
}

/** Someone's shared screen, as it arrives; yours as others see it. */
function Screen({ person }: { person: VoicePerson }) {
  const mine = useScreenShare((s) => s.stream);
  if (person.you) return mine ? <MyScreenPreview stream={mine} /> : null;
  return <PersonVideo identity={person.id} name={person.name} track="screen" />;
}

/** Someone's camera, as it arrives; yours as a mirror shows it. */
function Camera({ person }: { person: StagePerson }) {
  const mine = useMyVideo((s) => s.camera);
  if (person.you) return mine ? <SelfView stream={mine} /> : null;
  return <PersonVideo identity={person.id} name={person.name} />;
}

/** A voice channel's tiles, and its buttons once you're in. */
export function VoiceStage({ community, channel, people, menu, call }: { community: Community; channel: Channel; people: VoicePerson[]; menu: StageMenu; call: CallInfo | null }) {
  const show = useCommunityAction();
  return (
    <CallStage
      label={`In ${channel.name}`}
      people={people}
      menu={menu}
      call={call}
      invite={may(community, "invite") ? () => show("invite", community.id) : undefined}
    />
  );
}

/** How high the call is over the chat: more once there's a picture to see. */
const CALL_HIGH = "clamp(250px, 36vh, 380px)";
const VIDEO_HIGH = "clamp(300px, 56vh, 760px)";

/**
 * The call in a direct chat or group, over its messages. Mount in the chat;
 * it shows while you're in that chat's call. It can fill the chat.
 */
export function ChatCall({ chat }: { chat: ChatSummary }) {
  const call = useCall().data ?? null;
  const on = !!call && call.chatId === chat.id && !(call.state === "ringing" && !call.outgoing);
  return (
    <AnimatePresence initial={false}>
      {on && call && (
        <motion.div key={call.id} {...collapse} className="shrink-0 overflow-hidden">
          <ChatCallStage chat={chat} call={call} />
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function ChatCallStage({ chat, call }: { chat: ChatSummary; call: CallInfo }) {
  const me = useProfile();
  const find = useCallPeople(call.chatId);
  const levels = useCallLevels(call.state === "active");
  const [whole, setWhole] = useState(false);
  const [volume, setVolume] = useState<VolumeTarget | null>(null);
  const myCamera = useMyVideo((s) => !!s.camera);
  const people: StagePerson[] = [];
  if (me) {
    people.push({
      id: "me",
      name: me.name,
      color: me.color,
      avatar: me.avatar ?? null,
      you: true,
      live: !!call.screen,
      camera: myCamera,
      talking: !!levels?.me,
      muted: !call.microphone,
      deafened: !!call.deafened,
      silenced: false,
    });
  }
  // Until they're in, a friend shows as ringing; a group shows who has joined.
  if (!call.group && call.people.length === 0) {
    const friend = find(call.friendId);
    people.push({
      id: call.friendId,
      name: friend?.name ?? call.friendName,
      color: friend?.color ?? "#6c7168",
      avatar: friend?.avatar ?? null,
      you: false,
      live: false,
      talking: !!levels?.them,
      muted: false,
      deafened: false,
      silenced: false,
      reconnecting: call.reconnecting,
      note: call.state === "ringing" ? "Ringing…" : call.state === "connecting" ? "Connecting…" : undefined,
    });
  }
  for (const p of call.people) {
    const person = find(p.identity);
    people.push({
      id: p.identity,
      name: person?.name ?? (call.group ? "Someone" : call.friendName),
      color: person?.color ?? "#6c7168",
      avatar: person?.avatar ?? null,
      you: false,
      live: !!p.screen,
      camera: !!p.camera,
      talking: call.group ? !!levels?.talking.includes(p.identity) : !!levels?.them,
      muted: p.muted,
      deafened: p.deafened,
      silenced: false,
      reconnecting: p.reconnecting || call.reconnecting,
      quality: call.group && call.state === "active" ? p.quality : undefined,
    });
  }
  const menu: StageMenu = {
    open: (at, p) => {
      if (!call.group || p.you) return;
      at.preventDefault();
      setVolume({ identity: p.id, name: p.name, x: at.clientX, y: at.clientY });
    },
    volume: (p, x, y) => setVolume({ identity: p.id, name: p.name, x, y }),
  };
  // Someone starting to share is what you want to see: show it large.
  const sharing = people.find((p) => p.live && !p.you)?.id ?? null;
  useEffect(() => {
    if (sharing && useWatching.getState().streams.length === 0) watchOnly(sharing);
  }, [sharing]);
  const video = people.some((p) => p.live || p.camera);
  return (
    <div
      // Filling the chat, it covers everything under the chat's header.
      className={cn("flex flex-col border-b border-line bg-pane", whole && "absolute inset-x-0 top-13 bottom-0 z-20")}
      style={whole ? undefined : { height: video ? VIDEO_HIGH : CALL_HIGH }}
    >
      <CallStage
        label={`In the call with ${chat.kind === "group" ? chat.title : call.friendName}`}
        people={people}
        menu={menu}
        call={call}
        waiting={call.group && call.people.length === 0 ? (call.state === "ringing" ? "Ringing everyone…" : "Waiting for the others to join.") : undefined}
        extra={
          <Button
            variant="secondary"
            size="icon"
            aria-pressed={whole}
            aria-label={whole ? "Show messages" : "Hide messages"}
            data-tooltip={whole ? "Show messages" : "Hide messages"}
            onClick={() => setWhole(!whole)}
          >
            {whole ? <ChevronUp /> : <ChevronDown />}
          </Button>
        }
      />
      <PersonVolume at={volume} onClose={() => setVolume(null)} />
    </div>
  );
}

function CallStage({
  label,
  people,
  menu,
  call,
  invite,
  waiting,
  extra,
}: {
  label: string;
  people: StagePerson[];
  menu: StageMenu;
  call: CallInfo | null;
  invite?: () => void;
  /** Said in a tile of its own while you're the only one. */
  waiting?: string;
  /** A button after the call's own. */
  extra?: ReactNode;
}) {
  const watching = useWatching();
  const cameras = useShowingTracks(people.filter((p) => p.camera && !p.you).map((p) => p.id), "camera");
  const hasCamera = (p: StagePerson) => !!p.camera && (p.you || cameras.includes(p.id));
  const live = people.filter((p) => p.live);
  const { streams, focus } = watchedOf(watching, live.map((p) => p.id));
  const watched = streams.map((id) => live.find((p) => p.id === id)!);
  const camera = people.find((p) => p.id === watching.camera && hasCamera(p));
  // One stream large (or someone's camera), several side by side, or everyone.
  const stage = camera ?? live.find((p) => p.id === focus);
  const track: VideoTrackName = camera ? "camera" : "screen";
  const sideBySide = !stage && watched.length > 1;
  const corner = useCallShownAt("corner");
  const { show: showPeople, set: setShowPeople } = useShowPeople();
  // Only a voice channel passes on the sound of what's shared.
  const mySound = useScreenShare((s) => !!s.withAudio);
  const hasSound = (p: StagePerson) => !!call?.games && p.live && (!p.you || mySound);
  const [full, setFull] = useState(false);
  // They stopped sharing: back to everyone.
  useEffect(() => {
    if (!stage) setFull(false);
  }, [!!stage]); // eslint-disable-line react-hooks/exhaustive-deps
  const closeFull = useCallback(() => setFull(false), []);

  const person = (p: StagePerson) => (
    <PersonTile key={p.id} person={p} menu={menu} onWatch={hasCamera(p) ? () => watchCamera(p.id) : undefined} />
  );
  // Picking a screen: the only one, from everyone; another one, while watching.
  const screen = (p: StagePerson, small = false) => (
    <ScreenTile key={`${p.id}:screen`} person={p} small={small} watched={streams.includes(p.id)} onPick={() => (streams.length ? (streams.includes(p.id) ? focusOn(p.id) : watchToo(p.id)) : watchOnly(p.id))} />
  );
  const alone = !!call && people.length === 1 && !people[0]!.live && !people[0]!.camera;
  const tiles = [
    ...live.map((p) => screen(p)),
    ...people.map((p) => person(p)),
    ...(alone && (invite || waiting)
      ? [
          <li key="alone" className="flex flex-col items-center justify-center gap-3 overflow-hidden rounded-2xl border border-dashed border-line-strong p-4 text-center">
            <p className="text-[13.5px] text-muted">{waiting ? <Shimmer>{waiting}</Shimmer> : "You're the only one here."}</p>
            {invite && (
              <Button onClick={invite}>
                <UserPlus /> Invite people
              </Button>
            )}
          </li>,
        ]
      : []),
  ];
  const titleOf = (p: StagePerson, t: VideoTrackName) => (t === "screen" ? (p.you ? "Your screen" : `${p.name}'s screen`) : p.you ? "Your camera" : p.name);
  const title = stage ? titleOf(stage, track) : "";
  const big = stage && (track === "screen" ? <Screen person={stage} /> : <Camera person={stage} />);
  // Under what you watch: the other screens (the ones you watch first), then everyone.
  const notWatched = live.filter((p) => !streams.includes(p.id));
  const others = sideBySide ? notWatched : [...watched, ...notWatched].filter((p) => !(p === stage && track === "screen"));
  const strip = (stage || sideBySide) && (
    <ul aria-label={label} className="flex max-w-full shrink-0 gap-2 overflow-x-auto p-0.5 [&>li]:aspect-video [&>li]:w-40 [&>li]:shrink-0">
      {others.map((p) => screen(p, true))}
      {people.filter((p) => !(p === stage && track === "camera")).map((p) => person(p))}
    </ul>
  );
  useCallPlace("view", !!call);
  // The way out is in the corner; here only where there's no corner, or it's covered.
  const controls = (leave: boolean) => call && <CallControls call={call} big up leave={leave} />;
  const peopleButton = strip && (
    <OverButton
      label={showPeople ? "Hide people" : "Show people"}
      pressed={!showPeople}
      onClick={() => setShowPeople(!showPeople)}
      className={showPeople ? undefined : "text-volt"}
    >
      <Users className="size-4" />
    </OverButton>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-3">
      {/* With no corner on screen (a phone), what's wrong is said here. */}
      {call && !corner && <CallNotices call={call} />}
      {stage || sideBySide ? (
        <div className="flex min-h-0 flex-1 flex-col items-center gap-3">
          {stage ? (
            <div className="relative min-h-0 w-full flex-1 overflow-hidden rounded-2xl bg-black">
              {!full && (
                <button
                  type="button"
                  aria-label={watched.length > 1 && track === "screen" ? "Show side by side" : "Show everyone"}
                  data-tooltip={watched.length > 1 && track === "screen" ? "Show side by side" : "Show everyone"}
                  className="absolute inset-0 cursor-zoom-out"
                  onClick={() => (track === "camera" ? watchCamera(null) : watched.length > 1 ? focusOn(null) : stopWatchingAll())}
                >
                  {big}
                </button>
              )}
              <TileName top icon={track === "screen" ? <MonitorUp aria-hidden className="size-3.5" /> : <Video aria-hidden className="size-3.5" />}>
                {title}
              </TileName>
              {track === "screen" && (
                <span className="pointer-events-none absolute top-2.5 right-2.5">
                  <StreamQuality person={stage} />
                </span>
              )}
              <StreamBar>
                {track === "screen" && hasSound(stage) && <StreamVolume person={stage} className="bg-transparent" />}
                {track === "screen" && watched.length > 1 && (
                  <OverButton label="Show side by side" onClick={() => focusOn(null)}>
                    <LayoutGrid className="size-4" />
                  </OverButton>
                )}
                {peopleButton}
                <OverButton label="Full screen" onClick={() => setFull(true)}>
                  <Maximize className="size-4" />
                </OverButton>
                <BarDivider />
                <OverButton
                  label={track === "screen" ? "Stop watching" : "Show everyone"}
                  onClick={() => (track === "screen" ? stopWatching(stage.id) : watchCamera(null))}
                  className={track === "screen" ? "hover:bg-danger-fill hover:text-on-danger" : undefined}
                >
                  <X className="size-4" />
                </OverButton>
              </StreamBar>
            </div>
          ) : (
            <div className="relative flex min-h-0 w-full flex-1 flex-col">
              <Grid label="Streams you're watching" count={watched.length}>
                {watched.map((p) => (
                  <WatchedTile key={p.id} person={p} sound={hasSound(p)} />
                ))}
              </Grid>
              {peopleButton && <StreamBar className="top-2.5 bottom-auto z-10">{peopleButton}</StreamBar>}
            </div>
          )}
          <AnimatePresence initial={false}>
            {showPeople && (
              <motion.div key="people" {...collapse} className="flex max-w-full shrink-0 justify-center overflow-hidden">
                {strip}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      ) : (
        <Grid label={label} count={tiles.length}>
          {tiles}
        </Grid>
      )}
      {call && (
        <div className="flex shrink-0 flex-col items-center gap-1.5">
          <div className="flex max-w-full items-center gap-2 rounded-2xl border border-line bg-surface p-1.5 max-sm:gap-1 max-sm:[&>div]:gap-1">
            {controls(!corner)}
            {extra}
          </div>
          <TalkHint />
        </div>
      )}
      <FullScreen open={full && !!stage} title={title} onClose={closeFull} strip={strip || null} controls={
          <div className="flex items-center gap-2">
            {controls(true)}
            {stage && track === "screen" && hasSound(stage) && <StreamVolume person={stage} />}
          </div>
        }>
        <div className="relative h-full w-full">{full && big}</div>
      </FullScreen>
    </div>
  );
}

/**
 * The controls of a stream, together in one solid bar in its bottom right
 * corner, where they're easy to find over any picture.
 */
function StreamBar({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      role="toolbar"
      aria-label="Stream controls"
      className={cn(
        "absolute right-2.5 bottom-2.5 flex max-w-[calc(100%-20px)] items-center gap-0.5 rounded-xl border border-white/15 bg-black/80 p-1 text-white shadow-pop backdrop-blur-md",
        className,
      )}
    >
      {children}
    </div>
  );
}

function BarDivider() {
  return <span aria-hidden className="mx-0.5 h-5 w-px shrink-0 bg-white/20" />;
}

/** A button in a stream's control bar. */
function OverButton({ label, pressed, onClick, className, children }: { label: string; pressed?: boolean; onClick: () => void; className?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      data-tooltip={label}
      data-tooltip-side="top"
      onClick={onClick}
      className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg text-white hover:bg-white/15", className)}
    >
      {children}
    </button>
  );
}

/** One of several streams side by side: click to show it large, × to stop watching it. */
function WatchedTile({ person, sound }: { person: StagePerson; sound: boolean }) {
  return (
    <motion.li layout="position" transition={spring.smooth} {...TILE} className="group relative overflow-hidden rounded-2xl bg-black">
      <button type="button" aria-label={`Show ${person.you ? "your" : `${person.name}'s`} screen large`} onClick={() => focusOn(person.id)} className="absolute inset-0 cursor-zoom-in">
        <Screen person={person} />
      </button>
      <TileName top icon={<MonitorUp aria-hidden className="size-3.5 shrink-0" />}>
        {person.you ? "Your screen" : `${person.name}'s screen`}
      </TileName>
      <span className="pointer-events-none absolute top-2.5 right-2.5">
        <StreamQuality person={person} />
      </span>
      <StreamBar>
        {sound && <StreamVolume person={person} className="bg-transparent" />}
        <OverButton label="Show large" onClick={() => focusOn(person.id)}>
          <Maximize2 className="size-4" />
        </OverButton>
        <BarDivider />
        <OverButton label="Stop watching" onClick={() => stopWatching(person.id)} className="hover:bg-danger-fill hover:text-on-danger">
          <X className="size-4" />
        </OverButton>
      </StreamBar>
    </motion.li>
  );
}

/** Tiles below this wide scroll instead of getting smaller. */
const SMALLEST = 170;

function Grid({ label, count, children }: { label: string; count: number; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const fit = tileGrid(count, size.width, size.height);
  const tile = fit.tile < SMALLEST ? Math.min(size.width, SMALLEST) : fit.tile;
  return (
    <div ref={box} className="min-h-0 flex-1 overflow-y-auto">
      <ul
        aria-label={label}
        style={{ "--tile": `${tile}px` } as React.CSSProperties}
        className="flex min-h-full flex-wrap content-center items-center justify-center gap-2 [&>li]:aspect-video [&>li]:w-[var(--tile)]"
      >
        <AnimatePresence initial={false}>{children}</AnimatePresence>
      </ul>
    </div>
  );
}

/** The name on a tile: bottom left, or top left where the controls take the bottom. */
function TileName({ icon, top = false, children }: { icon?: ReactNode; top?: boolean; children: ReactNode }) {
  return (
    <span
      className={cn(
        "pointer-events-none absolute flex items-center gap-1.5 font-medium text-white",
        top
          ? "top-2.5 left-2.5 max-w-[60%] rounded-lg border border-white/15 bg-black/80 px-2.5 py-1 text-[12.5px] shadow-pop backdrop-blur-md"
          : "bottom-2 left-2 max-w-[calc(100%-16px)] rounded-lg bg-black/55 px-2 py-0.5 text-[12px]",
      )}
    >
      {icon}
      <span className="truncate">{children}</span>
    </span>
  );
}

/**
 * How loud someone's stream plays for you, apart from their voice; for your
 * own, how loud everyone hears it. Kept for next time.
 */
export function StreamVolume({ person, className }: { person: Pick<VoicePerson, "id" | "name" | "you">; className?: string }) {
  const volumes = usePersonVolumes();
  const me = useProfile()?.identityId;
  const key = streamKey(person.you ? (me ?? person.id) : person.id);
  const value = volumes.of(key);
  const mute = `${value === 0 ? "Unmute" : "Mute"} ${person.you ? "your" : "their"} stream`;
  return (
    <span className={cn("flex h-8 items-center gap-1.5 rounded-lg bg-black/55 pr-2.5 text-white", className)}>
      <button type="button" aria-pressed={value === 0} aria-label={mute} data-tooltip={mute} onClick={() => volumes.toggle(key)} className="flex size-8 items-center shrink-0 justify-center rounded-lg hover:bg-white/15">
        {value === 0 ? <VolumeOff className="size-4" /> : <Volume2 className="size-4" />}
      </button>
      <input
        type="range"
        min={0}
        max={200}
        step={5}
        value={value}
        aria-label={person.you ? "Your stream volume" : `${person.name}'s stream volume`}
        aria-valuetext={`${value}%`}
        data-tooltip={person.you ? `Everyone hears your stream at ${value}%` : `Stream volume: ${value}%`}
        onChange={(e) => volumes.set(key, Number(e.target.value))}
        className="w-20 min-w-0 flex-1 accent-[var(--color-volt)]"
      />
    </span>
  );
}

/** Live, with how you're sending it for your own. */
function StreamQuality({ person }: { person: VoicePerson }) {
  const line = useShareLine();
  return (
    <span className="flex items-center gap-1.5">
      {person.you && <span className="rounded-full bg-black/55 px-2 py-0.5 text-[11.5px] text-white">{line}</span>}
      <LiveBadge />
    </span>
  );
}

const TILE = {
  initial: { opacity: 0, scale: 0.96 },
  animate: { opacity: 1, scale: 1 },
  exit: { opacity: 0, scale: 0.96 },
};

/** A shared screen among the tiles; `watched` when it's one you watch, not shown large now. */
function ScreenTile({ person, small, watched = false, onPick }: { person: VoicePerson; small: boolean; watched?: boolean; onPick: () => void }) {
  const name = person.you ? "Your screen" : `${person.name}'s screen`;
  return (
    <motion.li layout="position" transition={spring.smooth} {...TILE} className={cn("relative overflow-hidden rounded-2xl bg-black", watched && "ring-2 ring-volt")}>
      <button
        type="button"
        aria-label={watched ? `Show ${person.you ? "your" : `${person.name}'s`} screen large` : `Watch ${person.you ? "your" : `${person.name}'s`} screen`}
        data-tooltip={small ? (watched ? "Show large" : "Watch too") : undefined}
        onClick={onPick}
        className="absolute inset-0 cursor-zoom-in"
      >
        <Screen person={person} />
      </button>
      <TileName icon={<MonitorUp aria-hidden className="size-3.5 shrink-0" />}>{name}</TileName>
      {!small && (
        <span className="pointer-events-none absolute top-2.5 right-2.5">
          <StreamQuality person={person} />
        </span>
      )}
    </motion.li>
  );
}

function PersonTile({ person: p, menu, onWatch }: { person: StagePerson; menu: StageMenu; onWatch?: () => void }) {
  const profile = useProfile();
  const trigger = useProfileTrigger(p.you ? profile?.identityId : p.id);
  return (
    <motion.li
      {...menu.source?.(p)}
      layout="position"
      transition={spring.smooth}
      {...TILE}
      tabIndex={0}
      aria-label={p.you ? `${p.name} (you)` : p.name}
      onContextMenu={(e) => menu.open(e, p)}
      onKeyDown={(e) => {
        if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
        const r = e.currentTarget.getBoundingClientRect();
        menu.open(menuAtButton(e, r.left + r.width / 2, r.bottom - 12), p);
      }}
      className={cn("@container relative flex flex-col items-center justify-center gap-2 overflow-hidden rounded-2xl border border-line", p.reconnecting && "opacity-60")}
    >
      {/* Their colour behind them, as on their profile. */}
      <span
        aria-hidden
        className="absolute inset-0"
        style={{ background: `radial-gradient(120% 90% at 50% 35%, color-mix(in oklab, ${p.color} 26%, transparent), transparent 72%), var(--color-surface)` }}
      />
      {onWatch && (
        <button type="button" aria-label={`Show ${p.you ? "your" : `${p.name}'s`} camera large`} onClick={onWatch} className="absolute inset-0 cursor-zoom-in bg-black">
          <Camera person={p} />
        </button>
      )}
      {!onWatch && <span {...trigger} aria-label={`${p.name}'s profile`} className="relative flex cursor-pointer rounded-[27px]">
        <span className="relative @max-[200px]:hidden">
          <SpeakingRing on={p.talking} size="xl" />
          <Avatar name={p.name} color={p.color} src={p.avatar} size="xl" />
        </span>
        <span className="relative @min-[200px]:hidden">
          <SpeakingRing on={p.talking} size="lg" />
          <Avatar name={p.name} color={p.color} src={p.avatar} size="lg" />
        </span>
      </span>}
      {p.note && (
        <span className="relative text-[12.5px] text-muted">
          <Shimmer>{p.note}</Shimmer>
        </span>
      )}
      {p.game && !onWatch && (
        <div className="relative px-3 @max-[280px]:hidden">
          <GameDetails game={p.game} you={p.you} />
        </div>
      )}
      <TileName
        icon={
          (p.muted || p.silenced || p.deafened) && (
            <span className="flex shrink-0 gap-1 text-danger">
              {(p.muted || p.silenced) && <MicOff aria-label={p.silenced ? "Microphone turned off by a moderator" : "Microphone off"} className="size-3.5" />}
              {p.deafened && <VolumeOff aria-label="Sound off" className="size-3.5" />}
            </span>
          )
        }
      >
        {p.name}
        {p.you && <span className="font-normal text-white/70"> (you)</span>}
      </TileName>
      {p.reconnecting ? (
        <span className="absolute right-2 bottom-2 rounded-lg bg-black/55 px-2 py-0.5 text-[11.5px] text-warning">
          <Shimmer>Reconnecting…</Shimmer>
        </span>
      ) : (
        p.quality !== undefined && (
          <button
            type="button"
            aria-haspopup="dialog"
            aria-label={`${p.name}'s volume. Connection: ${p.quality ? QUALITY_TEXT[p.quality] : "checking"}`}
            data-tooltip={p.quality ? `${QUALITY_TEXT[p.quality]} connection · Volume` : "Volume"}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              menu.volume?.(p, r.left, r.bottom + 6);
            }}
            className="absolute right-2 bottom-2 flex items-center gap-1.5 rounded-lg bg-black/55 px-1.5 py-1 text-white hover:bg-black/75"
          >
            <Volume2 className="size-3.5" />
            <SignalBars quality={p.quality} />
          </button>
        )
      )}
      <AnimatePresence>
        {/* With their camera on there's no picture to ring, so the whole tile is; otherwise its edge only warms up. */}
        {p.talking && (
          <motion.span
            key="talking"
            {...fade}
            aria-hidden
            className={cn(
              "pointer-events-none absolute inset-0 rounded-2xl ring-inset",
              onWatch
                ? "shadow-[inset_0_0_26px_color-mix(in_oklab,var(--sc-speaking)_38%,transparent)] ring-[2.5px] ring-speaking"
                : "ring-1 ring-speaking/45",
            )}
          />
        )}
      </AnimatePresence>
      {p.talking && <span className="sr-only">{p.name} is talking</span>}
    </motion.li>
  );
}

// The card over a channel's list ------------------------------------------------

const CARD = 260;
const OPEN_MS = 250;
const CLOSE_MS = 150;

/**
 * In the channel list: pointing at someone who's sharing opens a card
 * beside them with their screen, small, and Watch stream.
 */
export function useStreamCard(community: Community, channel: Channel, people: VoicePerson[]) {
  const [at, setAt] = useState<{ id: string; left: number; top: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const goWatch = useWatchStream(community, channel);
  useEffect(() => () => clearTimeout(timer.current), []);
  const later = (ms: number, run: () => void) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(run, ms);
  };
  const close = () => later(CLOSE_MS, () => setAt(null));
  const person = at && people.find((p) => p.id === at.id && p.live);
  const source = (p: VoicePerson) =>
    p.live
      ? {
          onPointerEnter: (e: React.PointerEvent<HTMLElement>) => {
            if (e.pointerType === "touch") return;
            const r = e.currentTarget.getBoundingClientRect();
            later(OPEN_MS, () => setAt({ id: p.id, left: r.right + 10, top: Math.max(8, Math.min(r.top - 8, window.innerHeight - 270)) }));
          },
          onPointerLeave: close,
        }
      : {};
  const card = createPortal(
    <AnimatePresence>
      {at && person && (
        <motion.div
          key={at.id}
          {...pop}
          role="dialog"
          aria-label={person.you ? "Your stream" : `${person.name}'s stream`}
          onPointerEnter={() => clearTimeout(timer.current)}
          onPointerLeave={close}
          style={{ left: at.left, top: at.top, width: CARD, transformOrigin: "left top" }}
          className="fixed z-50 rounded-2xl border border-line bg-canvas p-3 shadow-pane"
        >
          <div className="mb-2.5 flex items-center gap-2">
            <Avatar name={person.name} color={person.color} src={person.avatar} size="sm" />
            <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{person.name}</span>
            <LiveBadge />
          </div>
          <StreamPreview
            person={person}
            onWatch={() => {
              clearTimeout(timer.current);
              setAt(null);
              goWatch(person.id);
            }}
          />
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
  return { source, card, watch: goWatch };
}

/** Someone's shared screen, small, with Watch stream (or stopping your own). */
function StreamPreview({ person, onWatch }: { person: VoicePerson; onWatch: () => void }) {
  return (
    <div className="flex flex-col gap-2.5">
      <button type="button" aria-label={person.you ? "Show your stream" : `Watch ${person.name}'s stream`} onClick={onWatch} className="relative aspect-video overflow-hidden rounded-xl bg-black">
        <Screen person={person} />
      </button>
      {person.you ? (
        <Button size="sm" variant="danger" onClick={() => void stopScreenShare()}>
          <MonitorX /> Stop sharing
        </Button>
      ) : (
        <Button size="sm" variant="primary" onClick={onWatch}>
          <MonitorUp /> Watch stream
        </Button>
      )}
    </div>
  );
}

/** On a profile card: their stream, when you're in a voice channel with them. */
export function ProfileStream({ identity, name, you, onWatch }: { identity: string; name: string; you: boolean; onWatch: () => void }) {
  const navigate = useNavigate();
  const call = useCall().data;
  const live = you ? !!call?.screen : !!call?.people.some((p) => p.identity === identity && p.screen);
  if (!call?.games || !live) return null;
  const id = you ? "me" : identity;
  return (
    <div className="mt-3 rounded-xl bg-surface p-2.5">
      <div className="mb-2 flex items-center gap-2 text-[12.5px]">
        <span className="min-w-0 flex-1 truncate text-muted">In {call.friendName}</span>
        <LiveBadge />
      </div>
      <StreamPreview
        person={{ id, name, you, live: true, color: "", avatar: null, talking: false, muted: false, deafened: false, silenced: false }}
        onWatch={() => {
          watchToo(id);
          onWatch();
          // In voice channels `friendId` is the community.
          void navigate({ to: "/communities/$communityId/$channelId", params: { communityId: call.friendId, channelId: call.chatId } });
        }}
      />
    </div>
  );
}
