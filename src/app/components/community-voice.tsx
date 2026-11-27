/**
 * Who is in a voice channel: the people already there, and you once you join
 * (joining takes the call slot, like a call, so its controls and live pill
 * show). On a community server, who's there and who's muted come from the
 * server, and who's talking from the call's levels. In the preview the
 * people there take turns talking.
 */
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Avatar, fade } from "@selfchat/ui";
import { api, errorMessage } from "../core/api";
import { useCall, useProfile } from "../core/queries";
import { useCallLevels } from "./call";
import { LIVE, ME, findChannel, type Community, type Member, type Channel } from "../core/communities";

export interface VoicePerson {
  id: string;
  name: string;
  color: string;
  avatar: string | null;
  you: boolean;
  talking: boolean;
  muted: boolean;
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

export function leaveVoiceChannel() {
  void api.hangUp().catch(() => {});
}

/** Whether you're in this channel right now. */
export function useInChannel(channelId: string): boolean {
  return useCall().data?.chatId === channelId;
}

/** The people in a voice channel, with who's talking now. */
export function useVoiceChannel(community: Community, channel: Channel): VoicePerson[] {
  const call = useCall().data ?? null;
  const profile = useProfile();
  const inChannel = call?.chatId === channel.id;
  const levels = useCallLevels(inChannel && call?.state === "active");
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
  const people: VoicePerson[] = others.map((m) => ({
    id: m.id,
    name: m.name,
    color: m.color,
    avatar: null,
    you: false,
    // On a server, from what you hear (only while you're in the channel).
    talking: LIVE ? !!levels?.talking.includes(m.id) : talking === m.id,
    muted: muted.includes(m.id),
  }));
  if (inChannel && profile) {
    people.unshift({
      id: ME,
      name: profile.name,
      color: profile.color,
      avatar: profile.avatar ?? null,
      you: true,
      talking: !!levels?.me,
      muted: !call?.microphone,
    });
  }
  return people;
}

const RING = { xs: "rounded-[10px] ring-2", md: "rounded-[15px] ring-2", xl: "rounded-[30px] ring-[3px]" } as const;

/** A picture with a ring around it while its person talks. */
export function TalkingAvatar({ person, size }: { person: VoicePerson; size: "xs" | "md" | "xl" }) {
  return (
    <span className="relative inline-flex shrink-0">
      <Avatar name={person.name} color={person.color} src={person.avatar} size={size} />
      <AnimatePresence>
        {person.talking && (
          <motion.span
            key="talking"
            {...fade}
            aria-hidden
            className={`pointer-events-none absolute -inset-[3px] ring-success ${RING[size]}`}
          />
        )}
      </AnimatePresence>
      {person.talking && <span className="sr-only">{person.name} is talking</span>}
    </span>
  );
}
