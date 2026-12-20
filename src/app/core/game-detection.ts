/**
 * The game running on this computer: shown to your friends and communities
 * (unless you turned that off), and offered to share with one click in any
 * call. Looked for while the app is open; with showing it turned off, only
 * in a call or on Settings › Games. Only its name and since when goes to
 * others. The app finds it by its program (src-tauri/src/games.rs),
 * never by window titles.
 */
import { useEffect, useRef } from "react";
import { create } from "zustand";
import { toast } from "@selfchat/ui";
import { api, type CallInfo } from "./api";
import { findChannel, inVoiceChannel } from "./communities";
import type { GameActivity } from "./bindings";
import { detectGames } from "./native-capture";
import { useContacts } from "./queries";
import { runningGame, type DetectedGame } from "../lib/game-activity";
import { lastDays, withRunning, type KnownGame } from "../lib/game-list";
import { cameraPlatform } from "../lib/camera";

export const canDetectGames = api.kind === "preview" || cameraPlatform(navigator.userAgent, navigator.maxTouchPoints > 1) === "windows";

const SCAN_MS = 5000;
/** Outside a call there's no hurry. */
const QUIET_SCAN_MS = 15_000;
const SHOW_KEY = "selfchat-show-game";
const GAMES_KEY = "selfchat-games";
const NOTE_KEY = "selfchat-game-note";

interface Saved {
  games: KnownGame[];
  /** Communities that don't see what you're playing. */
  hiddenIn: string[];
  hideFromFriends: boolean;
  /** Messages make no sound and no notification while a game is running. */
  quiet: boolean;
}

interface Games extends Saved {
  /** Whether anyone sees the game you're playing. */
  show: boolean;
  setShow: (show: boolean) => void;
  setHiddenIn: (communities: string[]) => void;
  setHideFromFriends: (hide: boolean) => void;
  setQuiet: (quiet: boolean) => void;
  /** Off: a game is treated as if it weren't running. */
  setOff: (name: string, off: boolean) => void;
  add: (program: DetectedGame) => void;
  remove: (name: string) => void;
  seen: (running: DetectedGame[]) => void;
}

/** What the browser preview shows until you change something. */
function sample(): KnownGame[] {
  const days = (...minutes: number[]) => Object.fromEntries(lastDays(Date.now()).map((d, i) => [d, (minutes[i] ?? 0) * 60]));
  const game = (name: string, hoursAgo: number, hours: number, ...minutes: number[]): KnownGame => ({
    name, path: `C:/${name}.exe`, icon: null, last: Date.now() - hoursAgo * 3_600_000, played: hours * 3600, days: days(...minutes),
  });
  return [game("Kart Cup 4", 20, 41, 0, 55, 0, 80, 130, 95), game("Space Trader", 70, 112, 40, 0, 75, 30), game("Sky Builders", 24 * 12, 8)];
}

function load(): Saved {
  if (api.kind === "preview" && !localStorage.getItem(GAMES_KEY)) return { games: sample(), hiddenIn: [], hideFromFriends: false, quiet: false };
  try {
    const v = JSON.parse(localStorage.getItem(GAMES_KEY) ?? "{}");
    return { games: Array.isArray(v.games) ? v.games : [], hiddenIn: Array.isArray(v.hiddenIn) ? v.hiddenIn : [], hideFromFriends: v.hideFromFriends === true, quiet: v.quiet === true };
  } catch {
    return { games: [], hiddenIn: [], hideFromFriends: false, quiet: false };
  }
}

/** Your choices in Settings › Games. Kept on this device. */
export const useGames = create<Games>((set, get) => {
  const save = (change: Partial<Saved>) => {
    set(change);
    const { games, hiddenIn, hideFromFriends, quiet } = get();
    try {
      localStorage.setItem(GAMES_KEY, JSON.stringify({ games, hiddenIn, hideFromFriends, quiet }));
    } catch {
      // Not remembered after a restart; it still applies now.
    }
  };
  return {
    ...load(),
    show: localStorage.getItem(SHOW_KEY) !== "0",
    setShow: (show) => {
      set({ show });
      localStorage.setItem(SHOW_KEY, show ? "1" : "0");
    },
    setHiddenIn: (hiddenIn) => save({ hiddenIn }),
    setHideFromFriends: (hideFromFriends) => save({ hideFromFriends }),
    setQuiet: (quiet) => save({ quiet }),
    setOff: (name, off) => {
      save({ games: get().games.map((g) => (g.name === name ? { ...g, off } : g)) });
      if (off && useGame.getState().running?.name === name) useGame.setState({ running: null, game: null });
    },
    add: ({ name, path, icon }) => save({ games: [{ name, path, icon, last: null, added: true }, ...get().games.filter((g) => g.name !== name)] }),
    remove: (name) => {
      save({ games: get().games.filter((g) => g.name !== name) });
      if (useGame.getState().running?.name === name) useGame.setState({ running: null, game: null });
    },
    seen: (running) => {
      const games = withRunning(get().games, running, Date.now());
      if (games !== get().games) save({ games });
    },
  };
});

/**
 * The game running now (`game` is what others get of it), and whether you
 * wrote your own activity for this voice channel, which then stays there
 * instead of the game that was found.
 * `looking` counts the screens that want to know outside a call.
 */
export const useGame = create<{ running: DetectedGame | null; game: GameActivity | null; own: boolean; looking: number }>(() => ({ running: null, game: null, own: false, looking: 0 }));

/** You're in a game, not in selfchat, and chose Quiet while playing. */
export const quietNow = () => useGames.getState().quiet && !!useGame.getState().running?.window && !document.hasFocus();

type Choices = Pick<Games, "show" | "hiddenIn" | "hideFromFriends">;

/** Whether a community (or your friends, for none) may see your game. */
export function gameShownIn(community: string | null, { show, hiddenIn, hideFromFriends }: Choices): boolean {
  return show && (community === null ? !hideFromFriends : !hiddenIn.includes(community));
}

/** What the voice channel `channel` may see of `running`: nothing where you chose not to show it. */
export function shownGame(running: DetectedGame | null, channel: string, choices: Choices): string | null {
  if (!running || !choices.show) return null;
  const community = findChannel(channel)?.community.id;
  return community && !gameShownIn(community, choices) ? null : running.name;
}

/** Looks for a running game while this is on screen, in a call or not. */
export function useLookForGames() {
  useEffect(() => {
    useGame.setState((s) => ({ looking: s.looking + 1 }));
    return () => useGame.setState((s) => ({ looking: s.looking - 1 }));
  }, []);
}

/** When each game was first seen, so switching back to one keeps its time. */
const started = new Map<string, number>();

/** Looks for a running game, and tells your friends and communities. Mount once. */
export function useGameDetection(call: CallInfo | null) {
  useShareGame();
  const live = call && call.state === "active" && !call.reconnecting ? call.chatId : null;
  const channel = call && inVoiceChannel(call) ? live : null;
  const visit = call?.chatId ?? null;
  const canShow = !!call?.games;
  const choices = useGames();
  const own = useGame((s) => s.own);
  const running = useGame((s) => s.running);
  const looking = useGame((s) => s.looking > 0);
  const title = channel ? shownGame(running, channel, choices) : null;

  // Your own activity lasts for one visit to one channel.
  useEffect(() => () => useGame.setState({ own: false }), [visit]);

  const scanning = canDetectGames && (choices.show || choices.quiet || !!live || looking);
  const every = live || looking ? SCAN_MS : QUIET_SCAN_MS;
  useEffect(() => {
    if (!scanning) {
      useGame.setState({ running: null, game: null });
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const scan = async () => {
      const added = useGames.getState().games.filter((g) => g.added);
      const games = await detectGames(added.map(({ name, path }) => ({ name, path }))).catch(() => []);
      if (stopped) return;
      useGames.getState().seen(games);
      const off = new Set(useGames.getState().games.filter((g) => g.off).map((g) => g.name));
      const before = useGame.getState().running;
      const now = runningGame(games.filter((g) => !off.has(g.name)), before);
      for (const seen of started.keys()) if (!games.some((g) => g.name === seen)) started.delete(seen);
      for (const g of games) if (!started.has(g.name)) started.set(g.name, Math.floor(Date.now() / 1000));
      if (now?.name !== before?.name || now?.window !== before?.window) {
        const game = now && { title: now.name, details: "", join: "", started: started.get(now.name)! };
        useGame.setState({ running: now, game });
      }
      timer = setTimeout(scan, every);
    };
    void scan();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [scanning, every]);

  // What the channel was last told, so it's only told again when it changes.
  const told = useRef<string | null>(null);
  useEffect(() => {
    if (!channel || !canShow) {
      told.current = null;
      return;
    }
    if (own) {
      told.current = null;
      return;
    }
    if (title === told.current) return;
    told.current = title;
    const game = title ? { title, details: "", join: "", started: started.get(title) ?? Math.floor(Date.now() / 1000) } : null;
    // You may have just left or been moved: the next visit starts again.
    void api.setGameActivity(channel, game).catch(() => {
      told.current = null;
    });
  }, [channel, canShow, own, title]);
}

/** Tells the core the game you're playing and who may see it, and you, once, that friends do. */
function useShareGame() {
  const game = useGame((s) => s.game);
  const { show, hiddenIn, hideFromFriends } = useGames();
  const shown = show ? game : null;
  useEffect(() => {
    if (canDetectGames) void api.setGame(shown, hideFromFriends, hiddenIn).catch(() => {});
  }, [shown, hideFromFriends, hiddenIn]);

  const friends = !!useContacts().data?.some((c) => c.friend && !c.blocked);
  const seen = friends && !!shown && !hideFromFriends;
  useEffect(() => {
    if (!seen || localStorage.getItem(NOTE_KEY)) return;
    const note = () => {
      localStorage.setItem(NOTE_KEY, "1");
      toast({
        id: "game-note",
        text: "Friends can see the game you're playing",
        ms: 12_000,
        action: { label: "Turn off", run: () => useGames.getState().setShow(false) },
      });
    };
    if (document.hasFocus()) return note();
    // You're in the game: it waits until you're back here.
    window.addEventListener("focus", note, { once: true });
    return () => window.removeEventListener("focus", note);
  }, [seen]);
}
