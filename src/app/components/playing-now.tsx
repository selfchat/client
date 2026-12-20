/**
 * Playing now: the games your friends (or a community's members) are in,
 * one card for each game with everyone who's playing it, and a way to ask
 * to play along.
 */
import { useEffect, useState, type CSSProperties } from "react";
import { useNavigate } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { Gamepad2 } from "@selfchat/ui/icons";
import { Avatar, Button, collapse } from "@selfchat/ui";
import type { GameActivity } from "../core/bindings";
import { ME, type Community } from "../core/communities";
import { hasDraft, useDrafts } from "../core/drafts";
import { useGames } from "../core/game-detection";
import { useChats, useContacts, useProfile } from "../core/queries";
import { gameLink, playingTime } from "../lib/game-activity";
import { gameColor } from "../lib/game-look";
import { playedGames, type PlayedGame } from "../lib/playing";
import { GameTile } from "./game-tile";
import { openLink } from "./link-check";
import { useMyGame } from "./member-doing";
import { useProfileTrigger } from "./profile-card";

interface Person {
  id: string;
  name: string;
  color: string;
  avatar: string | null;
}

/** The time now, refreshed twice a minute for "12 min". */
export function useMinute(on = true): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

/**
 * Opens your chat with a friend with "Want to play …?" ready to send.
 * Nothing is sent for you, and a draft of yours stays as it is. Null when
 * they aren't a friend you have a chat with.
 */
export function useAskToPlay(): (identity: string, title: string) => (() => void) | null {
  const chats = useChats().data;
  const friends = useContacts().data;
  const navigate = useNavigate();
  return (identity, title) => {
    if (!friends?.some((c) => c.identityId === identity && c.friend && !c.blocked)) return null;
    const chat = chats?.find((c) => c.kind === "direct" && !c.request && c.members.some((m) => m.identityId === identity));
    if (!chat) return null;
    return () => {
      const { drafts, update } = useDrafts.getState();
      if (!hasDraft(drafts[chat.id])) update(chat.id, { text: `Want to play ${title}?` });
      void navigate({ to: "/direct/$chatId", params: { chatId: chat.id } });
    };
  };
}

/** Your friends' games, at the top of the Friends page. Shows nothing when nobody's playing. */
export function FriendsPlaying() {
  const friends = useContacts().data ?? [];
  const mine = useMyGame();
  const games = playedGames<Person>(
    friends.flatMap((c) => (c.friend && !c.blocked && c.game ? [{ who: { id: c.identityId, name: c.name, color: c.color, avatar: c.avatar ?? null }, game: c.game }] : [])),
  );
  const now = useMinute(games.length > 0);
  return (
    <AnimatePresence initial={false}>
      {games.length > 0 && (
        <motion.section key="playing" {...collapse} aria-label="Playing now" className="overflow-hidden">
          <h3 className="mt-5 mb-2 flex items-center gap-1.5 px-1 text-[12px] font-medium tracking-wide text-muted uppercase">
            <Gamepad2 aria-hidden className="size-3.5 text-volt-text" /> Playing now
          </h3>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,270px),1fr))] gap-2.5">
            {games.map((g) => (
              <GameCard key={g.title.toLowerCase()} game={g} now={now} mine={mine} />
            ))}
          </ul>
        </motion.section>
      )}
    </AnimatePresence>
  );
}

function GameCard({ game: g, now, mine }: { game: PlayedGame<Person>; now: number; mine: GameActivity | null }) {
  const yours = useGames((s) => s.games.some((k) => !k.off && k.name.toLowerCase() === g.title.trim().toLowerCase()));
  const together = mine?.title.trim().toLowerCase() === g.title.trim().toLowerCase();
  const count = g.players.length;
  return (
    <li className="glow flex flex-col rounded-2xl border border-line bg-surface p-3" style={{ "--glow": gameColor(g.title) } as CSSProperties}>
      <div className="flex items-center gap-3">
        <GameTile title={g.title} size="lg" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-display text-[15px] font-semibold tracking-tight">{g.title}</p>
          <p className="truncate text-[12.5px] text-muted">{together ? "You're playing this too" : yours ? "In your games" : count === 1 ? "1 friend playing" : `${count} friends playing`}</p>
        </div>
      </div>
      <ul className="mt-2.5 flex flex-col gap-1.5">
        {g.players.map((p) => (
          <PlayerRow key={p.who.id} person={p.who} game={p.game} now={now} />
        ))}
      </ul>
    </li>
  );
}

function PlayerRow({ person: p, game, now }: { person: Person; game: GameActivity; now: number }) {
  const profile = useProfileTrigger(p.id);
  const ask = useAskToPlay()(p.id, game.title);
  const url = gameLink(game.join);
  return (
    <li className="flex items-center gap-2.5">
      <span {...profile} aria-label={`${p.name}'s profile`} className="cursor-pointer rounded-[9px]">
        <Avatar name={p.name} color={p.color} src={p.avatar} size="sm" />
      </span>
      <span className="min-w-0 flex-1 text-[13.5px] leading-tight">
        <span className="block truncate font-medium">{p.name}</span>
        <span className="block truncate text-[12px] text-muted">{[game.details, playingTime(game.started, now)].filter(Boolean).join(" · ")}</span>
      </span>
      {url ? (
        <Button size="sm" variant="primary" aria-label={`Join ${p.name}'s game`} onClick={() => openLink(url)}>
          Join game
        </Button>
      ) : (
        ask && (
          <Button size="sm" aria-label={`Ask ${p.name} to play ${game.title}`} onClick={ask}>
            Ask to play
          </Button>
        )
      )}
    </li>
  );
}

/** What a community's members are playing, at the top of its member list. */
export function MembersPlaying({ community }: { community: Community }) {
  const profile = useProfile();
  const contacts = useContacts().data;
  const mine = useMyGame(community.id);
  const games = playedGames<Person>(
    community.members.flatMap((m) => {
      const you = m.id === ME || m.id === profile?.identityId;
      const identity = you ? profile?.identityId : m.id;
      const game = (identity && community.playing[identity]) || (you ? mine : null);
      if (!identity || !game || (!you && m.status === "offline")) return [];
      const avatar = (you ? profile?.avatar : contacts?.find((c) => c.identityId === m.id)?.avatar) ?? null;
      return [{ who: { id: identity, name: m.name, color: m.color, avatar }, game }];
    }),
  );
  return (
    <AnimatePresence initial={false}>
      {games.length > 0 && (
        <motion.section key="playing" {...collapse} aria-label="Playing now" className="overflow-hidden">
          <h3 className="flex items-center gap-1.5 px-2 pt-3 pb-1.5 text-[12.5px] font-medium text-muted">
            <Gamepad2 aria-hidden className="size-3.5 text-volt-text" /> Playing now
          </h3>
          <ul className="flex flex-col gap-1.5 px-1">
            {games.map((g) => (
              <li
                key={g.title.toLowerCase()}
                className="glow flex items-center gap-2.5 rounded-xl border border-line bg-surface p-2"
                style={{ "--glow": gameColor(g.title) } as CSSProperties}
              >
                <GameTile title={g.title} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-medium">{g.title}</p>
                  <p className="truncate text-[12px] text-muted">{g.players.length === 1 ? g.players[0]!.who.name : `${g.players.length} playing`}</p>
                </div>
                <span className="flex shrink-0 -space-x-2">
                  {g.players.slice(0, 3).map((p) => (
                    <PlayerFace key={p.who.id} person={p.who} />
                  ))}
                </span>
              </li>
            ))}
          </ul>
        </motion.section>
      )}
    </AnimatePresence>
  );
}

function PlayerFace({ person: p }: { person: Person }) {
  const profile = useProfileTrigger(p.id);
  return (
    <span {...profile} aria-label={`${p.name}'s profile`} data-tooltip={p.name} className="cursor-pointer rounded-[9px] ring-2 ring-surface">
      <Avatar name={p.name} color={p.color} src={p.avatar} size="sm" />
    </span>
  );
}
