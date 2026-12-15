/**
 * The game running on this computer: offered to share with one click in any
 * call, and shown to your voice channel (unless you turned that off). Only
 * while you're in a call or looking at Settings › Games, and only its name
 * goes to others. The app finds it by its program (src-tauri/src/games.rs),
 * never by window titles.
 */
import { useEffect, useRef } from "react";
import { create } from "zustand";
import { api, type CallInfo } from "./api";
import { findChannel, inVoiceChannel } from "./communities";
import { detectGames } from "./native-capture";
import { runningGame, type DetectedGame } from "../lib/game-activity";
import { withRunning, type KnownGame } from "../lib/game-list";
import { cameraPlatform } from "../lib/camera";

export const canDetectGames = api.kind === "preview" || cameraPlatform(navigator.userAgent, navigator.maxTouchPoints > 1) === "windows";

const SCAN_MS = 5000;
const SHOW_KEY = "selfchat-show-game";
const GAMES_KEY = "selfchat-games";

interface Saved {
  games: KnownGame[];
  /** Communities whose voice channels don't see what you're playing. */
  hiddenIn: string[];
}

interface Games extends Saved {
  /** Whether your voice channel sees the game you're playing. */
  show: boolean;
  setShow: (show: boolean) => void;
  setHiddenIn: (communities: string[]) => void;
  /** Off: a game is treated as if it weren't running. */
  setOff: (name: string, off: boolean) => void;
  add: (program: DetectedGame) => void;
  remove: (name: string) => void;
  seen: (running: DetectedGame[]) => void;
}

function load(): Saved {
  try {
    const v = JSON.parse(localStorage.getItem(GAMES_KEY) ?? "{}");
    return { games: Array.isArray(v.games) ? v.games : [], hiddenIn: Array.isArray(v.hiddenIn) ? v.hiddenIn : [] };
  } catch {
    return { games: [], hiddenIn: [] };
  }
}

/** Your choices in Settings › Games. Kept on this device. */
export const useGames = create<Games>((set, get) => {
  const save = (change: Partial<Saved>) => {
    set(change);
    const { games, hiddenIn } = get();
    try {
      localStorage.setItem(GAMES_KEY, JSON.stringify({ games, hiddenIn }));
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
    setOff: (name, off) => {
      save({ games: get().games.map((g) => (g.name === name ? { ...g, off } : g)) });
      if (off && useGame.getState().running?.name === name) useGame.setState({ running: null });
    },
    add: ({ name, path, icon }) => save({ games: [{ name, path, icon, last: null, added: true }, ...get().games.filter((g) => g.name !== name)] }),
    remove: (name) => {
      save({ games: get().games.filter((g) => g.name !== name) });
      if (useGame.getState().running?.name === name) useGame.setState({ running: null });
    },
    seen: (running) => {
      const games = withRunning(get().games, running, Date.now());
      if (games !== get().games) save({ games });
    },
  };
});

/**
 * The game running now, and whether you wrote your own activity for this
 * voice channel, which then stays instead of the game that was found.
 * `looking` counts the screens that want to know outside a call.
 */
export const useGame = create<{ running: DetectedGame | null; own: boolean; looking: number }>(() => ({ running: null, own: false, looking: 0 }));

/** What the voice channel `channel` may see of `running`: nothing where you chose not to show it. */
export function shownGame(running: DetectedGame | null, channel: string, { show, hiddenIn }: Pick<Games, "show" | "hiddenIn">): string | null {
  if (!running || !show) return null;
  const community = findChannel(channel)?.community.id;
  return community && hiddenIn.includes(community) ? null : running.name;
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

/** Looks for a running game while you're in a call. Mount once. */
export function useGameDetection(call: CallInfo | null) {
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
  useEffect(() => () => useGame.setState({ running: null, own: false }), [visit]);

  const scanning = canDetectGames && (!!live || looking);
  useEffect(() => {
    if (!scanning) return;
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
      if (now?.name !== before?.name || now?.window !== before?.window) useGame.setState({ running: now });
      timer = setTimeout(scan, SCAN_MS);
    };
    void scan();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [scanning, live]);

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
