/**
 * The game running on this computer: offered to share with one click in any
 * call, and shown to your voice channel (unless you turned that off). Only
 * while you're in a call, and only its name goes to others. The app
 * finds it by its program (src-tauri/src/games.rs), never by window titles.
 */
import { useEffect, useRef } from "react";
import { create } from "zustand";
import { api, type CallInfo } from "./api";
import { inVoiceChannel } from "./communities";
import { detectGames } from "./native-capture";
import { runningGame, type DetectedGame } from "../lib/game-activity";
import { cameraPlatform } from "../lib/camera";

export const canDetectGames = api.kind === "preview" || cameraPlatform(navigator.userAgent, navigator.maxTouchPoints > 1) === "windows";

const SCAN_MS = 5000;
const KEY = "selfchat-show-game";

/** Whether your voice channel sees the game you're playing. Kept on this device. */
export const useShowGame = create<{ show: boolean; set: (show: boolean) => void }>((set) => ({
  show: localStorage.getItem(KEY) !== "0",
  set: (show) => {
    set({ show });
    localStorage.setItem(KEY, show ? "1" : "0");
  },
}));

/**
 * The game running now, and whether you wrote your own activity for this
 * voice channel, which then stays instead of the game that was found.
 */
export const useGame = create<{ running: DetectedGame | null; own: boolean }>(() => ({ running: null, own: false }));

/** When each game was first seen, so switching back to one keeps its time. */
const started = new Map<string, number>();

/** Looks for a running game while you're in a call. Mount once. */
export function useGameDetection(call: CallInfo | null) {
  const live = call && call.state === "active" && !call.reconnecting ? call.chatId : null;
  const channel = call && inVoiceChannel(call) ? live : null;
  const visit = call?.chatId ?? null;
  const canShow = !!call?.games;
  const show = useShowGame((s) => s.show);
  const own = useGame((s) => s.own);
  const name = useGame((s) => s.running?.name ?? null);

  // Your own activity lasts for one visit to one channel.
  useEffect(() => () => useGame.setState({ running: null, own: false }), [visit]);

  useEffect(() => {
    if (!live || !canDetectGames) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const scan = async () => {
      const games = await detectGames().catch(() => []);
      if (stopped) return;
      const before = useGame.getState().running;
      const now = runningGame(games, before);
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
  }, [live]);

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
    const title = show ? name : null;
    if (title === told.current) return;
    told.current = title;
    const game = title ? { title, details: "", join: "", started: started.get(title) ?? Math.floor(Date.now() / 1000) } : null;
    // You may have just left or been moved: the next visit starts again.
    void api.setGameActivity(channel, game).catch(() => {
      told.current = null;
    });
  }, [channel, canShow, show, own, name]);
}
