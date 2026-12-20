/**
 * The in-game overlay: who's in your call, over the game you're playing
 * (Settings › Games). This decides who to show and tells the app's Rust
 * side, which keeps the window over the game (src-tauri/src/overlay.rs).
 */
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { api, type CallInfo } from "./api";
import type { OverlayCorner, OverlayPerson, OverlayView } from "./bindings";
import { ME, findChannel, inVoiceChannel, useCommunities } from "./communities";
import { useGame } from "./game-detection";
import { useChats, useContacts, useProfile } from "./queries";

const KEY = "selfchat-overlay";
const CORNERS: OverlayCorner[] = ["topLeft", "topRight", "bottomLeft", "bottomRight"];

interface Choices {
  on: boolean;
  corner: OverlayCorner;
  onlyTalking: boolean;
}

function load(): Choices {
  let v: Partial<Choices> = {};
  try {
    v = (JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Choices> | null) ?? {};
  } catch {
    // As if nothing was chosen yet.
  }
  return { on: v.on === true, corner: CORNERS.find((c) => c === v.corner) ?? "topLeft", onlyTalking: v.onlyTalking === true };
}

/** Your choices for the overlay. Kept on this computer. */
export const useOverlayChoices = create<Choices & { set: (change: Partial<Choices>) => void }>((set, get) => ({
  ...load(),
  set: (change) => {
    set(change);
    const { on, corner, onlyTalking } = get();
    try {
      localStorage.setItem(KEY, JSON.stringify({ on, corner, onlyTalking }));
    } catch {
      // Not remembered after a restart; it still applies now.
    }
  },
}));

/** Everyone in the call, you first. */
function useOverlayPeople(call: CallInfo | null): OverlayPerson[] {
  const me = useProfile();
  const contacts = useContacts().data;
  const chats = useChats().data;
  // Who's in a voice channel comes with its community, read through findChannel.
  const communities = useCommunities((s) => s.communities);
  return useMemo(() => {
    if (!call || !me) return [];
    const you = { id: ME, name: me.name, color: me.color, avatar: me.avatar ?? null, you: true, muted: !call.microphone, deafened: !!call.deafened };
    const found = inVoiceChannel(call) ? findChannel(call.chatId) : null;
    if (found) {
      const { community, channel } = found;
      const others = channel.voice.flatMap((id) => {
        const m = community.members.find((m) => m.id === id);
        if (!m || m.id === ME || m.id === me.identityId) return [];
        const muted = !!channel.voiceMuted?.includes(id) || !!channel.voiceSilenced?.includes(id);
        const avatar = contacts?.find((c) => c.identityId === id)?.avatar ?? null;
        return [{ id, name: m.name, color: m.color, avatar, you: false, muted, deafened: !!channel.voiceDeafened?.includes(id) }];
      });
      return [you, ...others];
    }
    const members = chats?.find((c) => c.id === call.chatId)?.members;
    const others = call.people.map((p) => {
      const who = members?.find((m) => m.identityId === p.identity) ?? contacts?.find((c) => c.identityId === p.identity);
      const name = who?.name ?? (call.group ? "Someone" : call.friendName);
      return { id: p.identity, name, color: who?.color ?? "#6c7168", avatar: who?.avatar ?? null, you: false, muted: p.muted, deafened: p.deafened };
    });
    return [you, ...others];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [call, me, contacts, chats, communities]);
}

/** Shows the overlay while you're in a call and a game is running. Mount once. */
export function useOverlay(call: CallInfo | null) {
  const { on, corner, onlyTalking } = useOverlayChoices();
  const game = useGame((s) => s.running?.path);
  const live = !!call && call.state === "active";
  const people = useOverlayPeople(on && live ? call : null);
  const direct = !!call && !call.group && !inVoiceChannel(call);
  const view = useMemo<OverlayView | null>(
    () => (on && live && game && people.length ? { game, corner, onlyTalking, direct, people } : null),
    [on, live, game, corner, onlyTalking, direct, people],
  );
  useEffect(() => void api.setOverlay(view).catch(() => {}), [view]);
}
