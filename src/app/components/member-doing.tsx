/**
 * What someone's doing in a community's voice channels: the line under
 * their name in the member list, and the panel on their profile card. That
 * they're in a voice channel shows to everyone who can see it; a game or a
 * shared screen only while you're in there with them.
 */
import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Gamepad2, MonitorUp, Volume2 } from "@selfchat/ui/icons";
import { Button, cn } from "@selfchat/ui";
import type { GameActivity } from "../core/bindings";
import { ME, useCommunities, type Community } from "../core/communities";
import { useCall, useProfile } from "../core/queries";
import { gameLink, playingTime } from "../lib/game-activity";
import { openLink } from "./link-check";

export interface Doing {
  channelId: string;
  channel: string;
  game: GameActivity | null;
  sharing: boolean;
}

/** `id` as the community knows them: your own is `ME`. */
export function useDoing(community: Community | undefined, id: string): Doing | null {
  const call = useCall().data;
  const profile = useProfile();
  if (!community) return null;
  const you = id === ME || id === profile?.identityId;
  const channel = Object.values(community.channels).find((c) => c.kind === "voice" && (you ? call?.chatId === c.id : c.voice.includes(id)));
  if (!channel) return null;
  const together = call?.chatId === channel.id;
  const identity = you ? profile?.identityId : id;
  return {
    channelId: channel.id,
    channel: channel.name,
    game: (together && identity && call?.games?.[identity]) || null,
    sharing: together && (you ? !!call?.screen : !!call?.people.some((p) => p.identity === id && p.screen)),
  };
}

export function doingText(d: Doing): string {
  return d.game ? `Playing ${d.game.title}` : d.sharing ? "Sharing their screen" : "In voice";
}

/** One line, for under a name. */
export function DoingLine({ doing: d, you }: { doing: Doing; you: boolean }) {
  const Icon = d.game ? Gamepad2 : d.sharing ? MonitorUp : Volume2;
  return (
    <span className="flex min-w-0 items-center gap-1 text-[12px] text-muted">
      <Icon className="size-3.5 shrink-0 text-volt-text" />
      <span className="truncate">{you && d.sharing && !d.game ? "Sharing your screen" : d.game ? d.game.title : doingText(d)}</span>
    </span>
  );
}

/** The game they're playing, or the voice channel they're in, on their profile card. */
export function DoingPanel({ identity, communityId, onLeave }: { identity: string; communityId: string | undefined; onLeave: () => void }) {
  const community = useCommunities((s) => s.communities.find((c) => c.id === communityId));
  const profile = useProfile();
  const navigate = useNavigate();
  const you = profile?.identityId === identity;
  const d = useDoing(community, identity);
  const [now, setNow] = useState(Date.now);
  const game = d?.game;
  useEffect(() => {
    if (!game) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [game]);
  if (!d) return null;
  const url = game && gameLink(game.join);
  const go = () => {
    onLeave();
    void navigate({ to: "/communities/$communityId/$channelId", params: { communityId: community!.id, channelId: d.channelId } });
  };
  const well = "flex shrink-0 items-center justify-center rounded-xl bg-surface-2 text-volt-text";
  return (
    <div className="mt-3 flex flex-col gap-2.5 rounded-xl border border-line bg-surface p-3">
      {game && (
        <>
          <p className="text-[12px] font-medium text-muted">Playing</p>
          <div className="flex items-center gap-3">
            <span className={cn(well, "size-12")}>
              <Gamepad2 className="size-6" />
            </span>
            <div className="min-w-0 flex-1 text-[12.5px]">
              <p className="truncate text-[13.5px] font-medium">{game.title}</p>
              {game.details && <p className="truncate text-muted">{game.details}</p>}
              <p className="text-faint">{playingTime(game.started, now)}</p>
            </div>
          </div>
          {!you && url && (
            <Button size="sm" className="w-full" onClick={() => openLink(url)}>
              Join game
            </Button>
          )}
        </>
      )}
      <button type="button" onClick={go} aria-label={`Open ${d.channel}`} className={cn("group flex items-center gap-2.5 text-left text-[13px]", game && "border-t border-line pt-2.5")}>
        <span className={cn(well, "size-8")}>
          <Volume2 className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[12px] text-faint">In voice</span>
          <span className="block truncate font-medium group-hover:underline">{d.channel}</span>
        </span>
      </button>
    </div>
  );
}
