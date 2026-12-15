import { useEffect } from "react";
import { create } from "zustand";
import { toast } from "@selfchat/ui";
import { api, errorMessage, type CallInfo } from "./api";
import { detectGames } from "./native-capture";
import { detectedGame } from "../lib/game-activity";
import { cameraPlatform } from "../lib/camera";

export const canDetectGames = api.kind === "tauri" && cameraPlatform(navigator.userAgent, navigator.maxTouchPoints > 1) === "windows";

// Consent lasts for this visit to one channel. Browsing another page leaves it running.
export const useDetection = create<{ channel: string | null }>(() => ({ channel: null }));

export function useGameDetection(call: CallInfo | null) {
  const channel = useDetection((s) => s.channel);
  const joined = call?.games && !call.reconnecting ? call.chatId : null;
  useEffect(() => {
    if (!channel) return;
    if (joined !== channel || !canDetectGames) {
      useDetection.setState({ channel: null });
      return;
    }
    let stopped = false;
    let previous: string | null = null;
    let timer: ReturnType<typeof setTimeout>;
    const scan = async () => {
      try {
        const names = await detectGames();
        if (stopped || useDetection.getState().channel !== channel) return;
        const title = detectedGame(names, previous);
        if (title !== previous) {
          await api.setGameActivity(channel, title ? { title, details: "", join: "", started: Math.floor(Date.now() / 1000) } : null);
          previous = title;
        }
        if (!stopped) timer = setTimeout(scan, 5000);
      } catch (e) {
        if (stopped || useDetection.getState().channel !== channel) return;
        useDetection.setState({ channel: null });
        toast({ id: "game-detection", text: errorMessage(e) });
      }
    };
    void scan();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [channel, joined]);
}
