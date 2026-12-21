/**
 * Who is in a voice channel: the people already there, and you once you join
 * (joining takes the call slot, like a call, so its controls and live pill
 * show). On a community server, who's there and who's muted come from the
 * server, and who's talking from the call's levels, or from the server for a
 * voice channel you're not in. In the preview the people there take turns
 * talking.
 */
import { elapsedClock } from "../lib/clock";
import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { LogIn, LogOut, Mic, MicOff, Volume2, VolumeOff } from "@selfchat/ui/icons";
import { Avatar, SpeakingRing, cn, fade, toast } from "@selfchat/ui";
import { api, errorMessage } from "../core/api";
import { useCall, useContactPictures, useProfile } from "../core/queries";
import { MonitorUp } from "@selfchat/ui/icons";
import { useMyVideo } from "../core/video";
import { streamKey, usePersonVolumes } from "../core/voice";
import { useCallLevels } from "./call";
import { PersonVolume, type VolumeTarget } from "./person-volume";
import { aboutPerson } from "./people";
import { inGroups, useContextMenu, type MenuItem } from "./menu";
import { LIVE, ME, findChannel, may, useCommunities, type Community, type Member, type Channel } from "../core/communities";
import { type MenuPoint } from "../lib/menu-point";

export interface VoicePerson {
  id: string;
  name: string;
  color: string;
  avatar: string | null;
  you: boolean;
  /** Their camera is on; known only where you are too. */
  camera?: boolean;
  live: boolean;
  game?: import("../core/bindings").GameActivity;
  talking: boolean;
  muted: boolean;
  deafened: boolean;
  /** A moderator turned their microphone off. */
  silenced: boolean;
}

/** Joins a voice channel, leaving the one you were in. Says why if it can't. */
export async function joinVoiceChannel(channelId: string) {
  const found = findChannel(channelId);
  try {
    await api.joinVoiceChannel(found?.community.id ?? "", channelId, found?.channel.name ?? "");
  } catch (e) {
    if (LIVE) alert(errorMessage(e));
  }
}

/** Whether you're in this channel right now. */
export function useInChannel(channelId: string): boolean {
  return useCall().data?.chatId === channelId;
}

/** The people in a voice channel, with who's talking now. */
export function useVoiceChannel(community: Community, channel: Channel): VoicePerson[] {
  const call = useCall().data ?? null;
  const profile = useProfile();
  const pictures = useContactPictures();
  const inChannel = call?.chatId === channel.id;
  const myCamera = useMyVideo((s) => !!s.camera);
  const levels = useCallLevels(inChannel && call?.state === "active");
  const told = useCommunities((s) => s.talking[channel.id]);
  const [talking, setTalking] = useState<string | null>(null);
  const others = channel.voice.map((id) => community.members.find((m) => m.id === id)).filter((m): m is Member => !!m);

  // The preview: someone in the channel talks for a moment, then someone else.
  const key = others.map((m) => m.id).join(",");
  useEffect(() => {
    if (!key || api.kind !== "preview") return setTalking(null);
    const ids = key.split(",");
    let i = Math.floor(Math.random() * ids.length);
    setTalking(ids[i]!);
    const t = setInterval(() => {
      i = (i + 1 + Math.floor(Math.random() * ids.length)) % ids.length;
      setTalking(Math.random() < 0.25 ? null : ids[i]!);
    }, 1800);
    return () => clearInterval(t);
  }, [key]);

  const muted = channel.voiceMuted ?? [];
  const silenced = channel.voiceSilenced ?? [];
  const people: VoicePerson[] = others.map((m) => ({
    id: m.id,
    name: m.name,
    color: m.color,
    avatar: pictures.get(m.id) ?? null,
    you: false,
    camera: !!(inChannel && call.people.some((person) => person.identity === m.id && person.camera)),
    live: !!(inChannel && call.people.some((person) => person.identity === m.id && person.screen)),
    game: inChannel ? call.games?.[m.id] : undefined,
    // On a server, from what you hear, or from what it says while you hear nothing.
    talking: !LIVE ? talking === m.id : !!(inChannel && !call.deafened ? levels?.talking : told)?.includes(m.id),
    muted: muted.includes(m.id),
    deafened: !!channel.voiceDeafened?.includes(m.id),
    silenced: silenced.includes(m.id),
  }));
  if (inChannel && profile) {
    people.unshift({
      id: ME,
      name: profile.name,
      color: profile.color,
      avatar: profile.avatar ?? null,
      you: true,
      camera: myCamera,
      live: !!call.screen,
      game: call.games?.[profile.identityId],
      talking: !!levels?.me,
      muted: !call?.microphone,
      deafened: !!call?.deafened,
      silenced: !!call?.mutedByModerator || silenced.includes(ME),
    });
  }
  return people;
}

/** A picture with a ring around it while its person talks. */
export function TalkingAvatar({ person, size }: { person: VoicePerson; size: "xs" | "md" | "xl" }) {
  return (
    <span className="relative inline-flex shrink-0">
      <Avatar name={person.name} color={person.color} src={person.avatar} size={size} />
      <SpeakingRing on={person.talking} size={size} />
      {person.talking && <span className="sr-only">{person.name} is talking</span>}
    </span>
  );
}

export function voiceCount(channel: Channel, joined: boolean) {
  const count = channel.voice.length + Number(joined);
  return channel.voiceLimit ? `${count}/${channel.voiceLimit}` : count ? String(count) : null;
}

/** Keep the clock local so the channel list doesn't render every second. */
export function VoiceActivity({ channel, joined }: { channel: Channel; joined: boolean }) {
  const count = channel.voice.length + Number(joined);
  const [now, setNow] = useState(Date.now);
  const [start] = useState(Date.now);
  const busy = count > 1;
  useEffect(() => {
    if (!busy) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [busy]);
  const seconds = Math.max(0, Math.floor((now - (channel.occupiedSince ?? start)) / 1000));
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-[11.5px] text-muted tabular-nums">
      {busy && <span data-tooltip="Time active on this device">{elapsedClock(seconds * 1000)}</span>}
      <span aria-label={`${count} in voice`}>{voiceCount(channel, joined)}</span>
    </span>
  );
}

/**
 * The menu for someone in a voice channel: their volume and muting them
 * for you, and for moderators turning their microphone off, moving them to
 * another voice channel or taking them out. Right-click (or the menu key)
 * on a person opens it.
 */
export function useVoicePersonMenu(community: Community, channel: Channel) {
  const menu = useContextMenu();
  const volumes = usePersonVolumes();
  const [volume, setVolume] = useState<VolumeTarget | null>(null);
  const { muteInVoice, moveInVoice, disconnectFromVoice } = useCommunities.getState();
  const act = (work: Promise<void>) => void work.catch((e) => toast({ id: "voice-moderation", text: errorMessage(e) }));
  const drag = useVoiceDrag(community, channel);
  const open = (e: MenuPoint, p: VoicePerson) => {
    const items: MenuItem[] = [];
    if (!p.you) {
      const quiet = volumes.of(p.id) === 0;
      items.push(
        { label: "Volume…", icon: <Volume2 />, run: () => setVolume({ identity: p.id, name: p.name, x: e.clientX, y: e.clientY }) },
        quiet
          ? { label: "Unmute for you", icon: <Volume2 />, run: () => volumes.toggle(p.id) }
          : { label: "Mute for you", icon: <VolumeOff />, run: () => volumes.toggle(p.id) },
      );
      if (p.live) {
        const stream = streamKey(p.id);
        items.push(
          { label: "Stream volume…", divider: true, icon: <MonitorUp />, run: () => setVolume({ identity: stream, name: `${p.name}'s stream`, x: e.clientX, y: e.clientY }) },
          { label: volumes.of(stream) === 0 ? "Unmute their stream" : "Mute their stream", icon: volumes.of(stream) === 0 ? <Volume2 /> : <VolumeOff />, run: () => volumes.toggle(stream) },
        );
      }
    }
    const moderate: MenuItem[] = [];
    if (may(community, "muteOthers", channel.id)) {
      const who = p.you ? "your" : "their";
      if (p.silenced) moderate.push({ label: `Allow ${who} microphone again`, icon: <Mic />, run: () => act(muteInVoice(community.id, p.id, false)) });
      else if (!p.you) moderate.push({ label: "Turn off their microphone", icon: <MicOff />, run: () => act(muteInVoice(community.id, p.id, true)) });
    }
    if (!p.you && may(community, "moveOthers", channel.id)) {
      const targets = Object.values(community.channels).filter((c) => c.kind === "voice" && c.id !== channel.id && may(community, "moveOthers", c.id));
      if (targets.length) {
        moderate.push({
          label: "Move to",
          icon: <LogIn />,
          run: () => {},
          items: targets.map((t) => ({ label: t.name, icon: null, run: () => act(moveInVoice(community.id, p.id, t.id)) })),
        });
      }
      moderate.push({ label: "Take out of voice channel", icon: <LogOut />, danger: true, run: () => act(disconnectFromVoice(community.id, p.id)) });
    }
    menu.open(e, inGroups(items, moderate), { about: aboutPerson(p) });
  };
  const element = (
    <>
      {drag.overlay}
      {menu.menu}
      <PersonVolume at={volume} onClose={() => setVolume(null)} />
    </>
  );
  return { open, element, source: drag.source };
}

/** Keep moving a person separate from dragging the channel they are in. */
function useVoiceDrag(community: Community, channel: Channel) {
  const [drag, setDrag] = useState<{ name: string; x: number; y: number; over: string | null } | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  function source(person: VoicePerson) {
    if (person.you || !may(community, "moveOthers", channel.id)) return { "data-no-drag": true };
    return {
      "data-no-drag": true,
      style: { cursor: "grab", userSelect: "none", touchAction: "none" } as const,
      onDragStartCapture: (e: React.DragEvent) => e.preventDefault(),
      onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
        if (e.button !== 0 || !e.isPrimary) return;
        const { clientX, clientY, pointerId } = e;
        pending.current?.abort();
        const controller = new AbortController();
        pending.current = controller;
        const options = { signal: controller.signal, capture: true };
        let active = false;
        const cancel = () => {
          controller.abort();
          setDrag(null);
        };
        function target(event: PointerEvent) {
          const c = useCommunities.getState().communities.find((item) => item.id === community.id);
          if (!c || !c.channels[channel.id]?.voice.includes(person.id) || !may(c, "moveOthers", channel.id)) return null;
          const hit = document.elementFromPoint(event.clientX, event.clientY);
          if (hit?.closest("[data-voice-remove]")) return { remove: true, name: "", id: "" };
          const row = hit?.closest<HTMLElement>("[data-voice-room]");
          const id = row?.dataset.voiceRoom;
          const room = id && c.channels[id];
          if (!room || row?.dataset.community !== c.id || room.kind !== "voice" || room.id === channel.id || !may(c, "moveOthers", room.id)) return null;
          return { remove: false, name: room.name, id: room.id };
        }
        window.addEventListener("pointermove", (event) => {
          if (event.pointerId !== pointerId) return;
          if (!active && Math.hypot(event.clientX - clientX, event.clientY - clientY) < 7) return;
          active = true;
          setDrag({ name: person.name, x: event.clientX, y: event.clientY, over: target(event)?.name ?? null });
        }, options);
        window.addEventListener("pointerup", (event) => {
          if (event.pointerId !== pointerId) return;
          const to = active && target(event);
          cancel();
          if (!active) return;
          const block = (click: MouseEvent) => { click.preventDefault(); click.stopPropagation(); };
          window.addEventListener("click", block, { capture: true, once: true });
          setTimeout(() => window.removeEventListener("click", block, true), 0);
          if (!to) return;
          const store = useCommunities.getState();
          const action = to.remove ? store.disconnectFromVoice(community.id, person.id) : store.moveInVoice(community.id, person.id, to.id);
          void action.catch((error) => toast({ id: "voice-moderation", text: errorMessage(error) }));
        }, options);
        window.addEventListener("pointercancel", cancel, options);
        window.addEventListener("blur", cancel, { signal: controller.signal });
        window.addEventListener("keydown", (event) => {
          if (event.key === "Escape") { event.stopPropagation(); cancel(); }
        }, options);
      },
    };
  }
  const overlay = createPortal(
    <AnimatePresence>
      {drag && (
        <motion.div key="voice-drag" {...fade} className="pointer-events-none fixed inset-0 z-[100]">
          <div className="absolute max-w-48 truncate rounded-lg border border-line bg-surface px-3 py-2 text-sm text-fg shadow-pane"
            style={{ left: Math.max(4, Math.min(drag.x + 12, window.innerWidth - 200)), top: Math.max(4, drag.y - 48) }}>
            {drag.name}{drag.over && ` → ${drag.over}`}
          </div>
          <div data-voice-remove className={cn("pointer-events-auto absolute bottom-6 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-xl border border-danger bg-surface px-5 py-4 text-danger shadow-pane", drag.over === "" && "ring-2 ring-danger")}>
            <LogOut className="size-4" /> Take out of voice channel
          </div>
        </motion.div>
      )}
    </AnimatePresence>, document.body);
  return { source, overlay };
}

/** Says what a moderator did to you in a voice channel. */
export function useVoiceNotices() {
  useEffect(
    () =>
      api.onEvent((e) => {
        if (e.kind !== "voiceNotice") return;
        const c = useCommunities.getState().communities.find((x) => x.id === e.community);
        const by = c?.members.find((m) => m.id === e.notice.by)?.name ?? "A moderator";
        const text =
          e.notice.kind === "moved"
            ? `${by} moved you to ${c?.channels[e.notice.channel]?.name ?? "another voice channel"}.`
            : e.notice.kind === "removed"
              ? `${by} took you out of the voice channel.`
              : e.notice.kind === "micOff"
                ? `${by} turned off your microphone. Only a moderator can turn it back on.`
                : `${by} allowed your microphone again.`;
        toast({ id: `voice-notice-${e.notice.kind}`, text });
      }),
    [],
  );
}
