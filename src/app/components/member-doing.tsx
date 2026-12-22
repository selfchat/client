/**
 * What someone's doing: the game they're playing and the voice channel
 * they're in. The line under a name in the chat list, the Friends page and
 * the member list, and the panel on a profile card. A game shows to friends
 * and communities, wherever the player hasn't hidden it; a shared screen
 * only while you're in the voice channel with them.
 */
import type { CSSProperties } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Gamepad2, MonitorUp, Volume2 } from "@selfchat/ui/icons";
import { Button, cn } from "@selfchat/ui";
import type { GameActivity } from "../core/bindings";
import { ME, useCommunities, type Community } from "../core/communities";
import { gameShownIn, useGame, useGames } from "../core/game-detection";
import { useAppState, useCall, useContacts, useProfile } from "../core/queries";
import { onlineIn } from "../lib/online-in";
import { gameLink, playingTime } from "../lib/game-activity";
import { gameColor } from "../lib/game-look";
import { GameTile } from "./game-tile";
import { openLink } from "./link-check";
import { useAskToPlay, useMinute } from "./playing-now";
import { useMyStatus } from "./status-menu";

export interface Doing {
  /** The voice channel they're in, if they are. */
  channel: { id: string; name: string } | null;
  game: GameActivity | null;
  sharing: boolean;
}

/** The game you're playing as others see it: your friends, or a community's members. */
export function useMyGame(communityId?: string): GameActivity | null {
  const { game } = useGame();
  const choices = useGames();
  const { shown } = useMyStatus();
  const privacy = useAppState().data?.settings.privacy;
  const communities = useCommunities((s) => s.communities);
  const community = communities.find((c) => c.id === communityId);
  // Whoever sees you offline sees no game either.
  if (!game || shown === "invisible" || privacy?.onlineTo === "nobody") return null;
  if (privacy && community && !onlineIn(privacy, community, communities)) return null;
  return gameShownIn(communityId ?? null, choices) ? game : null;
}

/** `id` as the community knows them: your own is `ME`. */
export function useDoing(community: Community | undefined, id: string): Doing | null {
  const call = useCall().data;
  const profile = useProfile();
  const mine = useMyGame(community?.id);
  if (!community) return null;
  const you = id === ME || id === profile?.identityId;
  const channel = Object.values(community.channels).find((c) => c.kind === "voice" && (you ? call?.chatId === c.id : c.voice.includes(id)));
  const together = !!channel && call?.chatId === channel.id;
  const identity = you ? profile?.identityId : id;
  // In a voice channel together, it can have details and a join link.
  const game = (identity && ((together && call?.games?.[identity]) || community.playing[identity])) || (you && mine) || null;
  if (!channel && !game) return null;
  return {
    channel: channel ? { id: channel.id, name: channel.name } : null,
    game,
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

/** "Playing Chess", for under a friend's name. */
export function PlayingLine({ game, className }: { game: GameActivity; className?: string }) {
  return (
    <span className={cn("flex min-w-0 items-center gap-1", className)}>
      <Gamepad2 aria-hidden className="size-3.5 shrink-0 text-volt-text" />
      <span className="truncate">Playing {game.title}</span>
    </span>
  );
}

/** The game they're playing and the voice channel they're in, on their profile card and chat details. */
export function DoingPanel({ identity, communityId, onLeave }: { identity: string; communityId?: string; onLeave?: () => void }) {
  const community = useCommunities((s) => s.communities.find((c) => c.id === communityId));
  const profile = useProfile();
  const navigate = useNavigate();
  const you = profile?.identityId === identity;
  const doing = useDoing(community, identity);
  const myGame = useMyGame();
  const friend = useContacts().data?.find((c) => c.identityId === identity);
  // Friends tell you what they're playing themselves, in a community or not.
  const game = doing?.game ?? (you ? myGame : friend && !friend.blocked ? friend.game : null);
  const channel = doing?.channel;
  const now = useMinute(!!game);
  const askToPlay = useAskToPlay();
  if (!game && !channel) return null;
  const url = game && gameLink(game.join);
  const ask = !you && game && !url ? askToPlay(identity, game.title) : null;
  const go = () => {
    onLeave?.();
    void navigate({ to: "/communities/$communityId/$channelId", params: { communityId: community!.id, channelId: channel!.id } });
  };
  const well = "flex shrink-0 items-center justify-center rounded-xl bg-surface-2 text-volt-text";
  return (
    <div
      className={cn("mt-3 flex flex-col gap-2.5 rounded-xl border border-line bg-surface p-3", game && "glow")}
      style={game ? ({ "--glow": gameColor(game.title) } as CSSProperties) : undefined}
    >
      {game && (
        <>
          <p className="text-[12px] font-medium text-muted">Playing</p>
          <div className="flex items-center gap-3">
            <GameTile title={game.title} size="lg" />
            <div className="min-w-0 flex-1 text-[12.5px]">
              <p className="truncate text-[13.5px] font-medium">{game.title}</p>
              {game.details && <p className="truncate text-muted">{game.details}</p>}
              <p className="text-muted">{playingTime(game.started, now)}</p>
            </div>
          </div>
          {!you && url && (
            <Button size="sm" className="w-full" onClick={() => openLink(url)}>
              Join game
            </Button>
          )}
          {ask && (
            <Button
              size="sm"
              className="w-full"
              onClick={() => {
                onLeave?.();
                ask();
              }}
            >
              Ask to play
            </Button>
          )}
        </>
      )}
      {channel && (
        <button type="button" onClick={go} aria-label={`Open ${channel.name}`} className={cn("group flex items-center gap-2.5 text-left text-[13px]", game && "border-t border-line pt-2.5")}>
          <span className={cn(well, "size-8")}>
            <Volume2 className="size-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[12px] text-faint">In voice</span>
            <span className="block truncate font-medium group-hover:underline">{channel.name}</span>
          </span>
        </button>
      )}
    </div>
  );
}
