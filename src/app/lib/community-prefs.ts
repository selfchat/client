/**
 * Choices about a community kept on this device: muting it (for a while or
 * until you turn it back on) and hiding its muted channels. Like a chat's
 * mute, they're yours alone, so the community server never hears of them.
 */
import { create } from "zustand";

const KEY = "selfchat.communityPrefs";

export interface CommunityPrefs {
  /** Muted until this time (ms), or `true` until you turn it back on. */
  mutedUntil?: number | true;
  /** Hide channels you've muted, unless you're in one. */
  hideMuted?: boolean;
  notifications?: "all" | "mentions" | "nothing";
}

export function shouldNotify(mode: CommunityPrefs["notifications"], mentioned: boolean) {
  return mode !== "nothing" && (mode !== "mentions" || mentioned);
}

type All = Record<string, CommunityPrefs>;

function load(): All {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

function save(all: All) {
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Not remembered after a restart; it still applies now.
  }
}

/** How long muting lasts, for the Mute community menu. */
export const MUTE_FOR: { label: string; ms: number | null }[] = [
  { label: "For 15 minutes", ms: 15 * 60_000 },
  { label: "For 1 hour", ms: 60 * 60_000 },
  { label: "For 8 hours", ms: 8 * 60 * 60_000 },
  { label: "For 24 hours", ms: 24 * 60 * 60_000 },
  { label: "Until I turn it back on", ms: null },
];

/** Whether a mute is on at `now`. */
export function isMuted(p: CommunityPrefs | undefined, now = Date.now()): boolean {
  return p?.mutedUntil === true || (typeof p?.mutedUntil === "number" && p.mutedUntil > now);
}

export const useCommunityPrefs = create<{
  prefs: All;
  set: (id: string, change: Partial<CommunityPrefs>) => void;
}>((set, get) => ({
  prefs: load(),
  set: (id, change) => {
    const next = { ...get().prefs, [id]: { ...get().prefs[id], ...change } };
    save(next);
    set({ prefs: next });
  },
}));

export function prefsOf(id: string): CommunityPrefs | undefined {
  return useCommunityPrefs.getState().prefs[id];
}
