/**
 * How you talk on calls: the voice settings kept by the core, how loud you
 * play each person, and the call shortcuts, which are this computer's keys.
 */
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { isTauri } from "@tauri-apps/api/core";
import { api, type CallInfo, type VideoSettings, type VoiceSettings } from "./api";
import { isMobileDevice } from "../lib/platform";
import { playSound } from "./sounds";
import {
  aloneModifier,
  defaultShortcuts,
  holds,
  matches,
  platformOf,
  releases,
  shortcutLabel,
  typesText,
  withShortcut,
  type CallShortcuts,
  type Shortcut,
  type ShortcutName,
} from "../lib/shortcuts";

export const PLATFORM = platformOf(typeof navigator === "undefined" ? "" : navigator.userAgent);

const VOICE_KEY = ["voice-settings"] as const;
const VIDEO_KEY = ["video-settings"] as const;

/** Your camera and how much video to send, and a way to change part of it. */
export function useVideoSettings() {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: VIDEO_KEY, queryFn: () => api.videoSettings(), staleTime: Infinity });
  const save = useMutation({
    mutationFn: (next: VideoSettings) => api.setVideoSettings(next),
    onError: () => void qc.invalidateQueries({ queryKey: VIDEO_KEY }),
  });
  const change = (patch: Partial<VideoSettings>) => {
    const now = qc.getQueryData<VideoSettings>(VIDEO_KEY);
    if (!now) return;
    const next = { ...now, ...patch };
    qc.setQueryData(VIDEO_KEY, next);
    save.mutate(next);
  };
  return { settings: query.data, change, error: save.error ?? query.error };
}
const VOLUMES_KEY = ["person-volumes"] as const;

/** How you talk on calls, and a way to change part of it. */
export function useVoiceSettings() {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: VOICE_KEY, queryFn: () => api.voiceSettings(), staleTime: Infinity });
  const save = useMutation({
    mutationFn: (next: VoiceSettings) => api.setVoiceSettings(next),
    // The core has the truth: read it again if saving went wrong.
    onError: () => void qc.invalidateQueries({ queryKey: VOICE_KEY }),
  });
  const change = (patch: Partial<VoiceSettings>) => {
    const now = qc.getQueryData<VoiceSettings>(VOICE_KEY);
    if (!now) return;
    const next = { ...now, ...patch };
    qc.setQueryData(VOICE_KEY, next);
    save.mutate(next);
  };
  return { settings: query.data, change, error: save.error ?? query.error };
}

/** How loud you play each person in group calls, in percent. */
const BEFORE = "selfchat-volumes-before";

/** How loud the people you muted were, so unmuting goes back to it. */
function volumesBefore(): Record<string, number> {
  try {
    return (JSON.parse(localStorage.getItem(BEFORE) ?? "{}") as Record<string, number> | null) ?? {};
  } catch {
    return {};
  }
}

function saveVolumesBefore(v: Record<string, number>) {
  try {
    localStorage.setItem(BEFORE, JSON.stringify(v));
  } catch {
    // Unmuting goes back to 100% then.
  }
}

/** What the volume of someone's shared sound is kept under, apart from their voice's (the same as `stream_key` in the core). */
export const streamKey = (identity: string) => `stream:${identity}`;

export function usePersonVolumes() {
  const qc = useQueryClient();
  const volumes = useQuery({ queryKey: VOLUMES_KEY, queryFn: () => api.personVolumes(), staleTime: Infinity }).data ?? {};
  const set = (identity: string, percent: number) => {
    qc.setQueryData<Record<string, number>>(VOLUMES_KEY, (v) => ({ ...v, [identity]: percent }));
    void api.setPersonVolume(identity, percent).catch(() => void qc.invalidateQueries({ queryKey: VOLUMES_KEY }));
  };
  const of = (identity: string) => volumes[identity] ?? 100;
  return {
    of,
    set,
    /** Mutes them, or goes back to how loud they were before. */
    toggle: (identity: string) => {
      const now = of(identity);
      const before = volumesBefore();
      if (now > 0) saveVolumesBefore({ ...before, [identity]: now });
      set(identity, now > 0 ? 0 : (before[identity] ?? 100));
    },
  };
}

// Shortcuts ---------------------------------------------------------------

const KEYS = "selfchat.callShortcuts";
const ANYWHERE = "selfchat.talkKeyAnywhere";

/** Computers can hear the talk key while selfchat isn't in front; phones, iPad and the browser preview can't. */
export const CAN_TALK_ANYWHERE = !isMobileDevice && isTauri();

function savedAnywhere(): boolean {
  try {
    return localStorage.getItem(ANYWHERE) !== "false";
  } catch {
    return true;
  }
}

function savedShortcuts(): CallShortcuts {
  const start = defaultShortcuts(PLATFORM);
  try {
    const raw = localStorage.getItem(KEYS);
    return raw ? { ...start, ...(JSON.parse(raw) as Partial<CallShortcuts>) } : start;
  } catch {
    return start;
  }
}

export const useCallShortcuts = create<{
  keys: CallShortcuts;
  /** A shortcut is being chosen: the keys pressed now don't act on the call. */
  capturing: boolean;
  /** The talk key works while selfchat isn't in front, on this computer. */
  anywhere: boolean;
  /** Why the talk key couldn't be made to work anywhere, last time a call tried. */
  anywhereError: string | null;
  set: (name: ShortcutName, s: Shortcut | null) => void;
  setCapturing: (on: boolean) => void;
  setAnywhere: (on: boolean) => void;
}>((set) => ({
  keys: savedShortcuts(),
  capturing: false,
  anywhere: savedAnywhere(),
  anywhereError: null,
  setAnywhere: (anywhere) => {
    try {
      localStorage.setItem(ANYWHERE, String(anywhere));
    } catch {
      // Not remembered; it still works until selfchat closes.
    }
    set({ anywhere, anywhereError: null });
  },
  set: (name, s) =>
    set((state) => {
      const keys = withShortcut(state.keys, name, s);
      try {
        localStorage.setItem(KEYS, JSON.stringify(keys));
      } catch {
        // Not remembered; it still works until selfchat closes.
      }
      return { keys };
    }),
  setCapturing: (capturing) => set({ capturing }),
}));

/** A shortcut's name on this computer ("Ctrl+Shift+M"), or null when it has none. */
export function useShortcutLabel(name: ShortcutName): string | null {
  const s = useCallShortcuts((x) => x.keys[name]);
  return s ? shortcutLabel(s, PLATFORM) : null;
}

/** Presses and releases of the push to talk key reach the core in order. */
let talking = Promise.resolve();
function talk(held: boolean) {
  talking = talking.then(() => api.setTalking(held)).catch(() => {});
}

function inTextBox(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !["range", "checkbox", "radio", "button"].includes((el as HTMLInputElement).type));
}

/**
 * The call's keyboard shortcuts, while selfchat is the window in front: the
 * microphone and sound switches, and holding your key to talk. On a
 * computer the talk key also works while selfchat isn't in front, unless
 * you turned that off. Mount once.
 */
export function useCallKeys(call: CallInfo | null) {
  const keys = useCallShortcuts((s) => s.keys);
  const anywhere = useCallShortcuts((s) => s.anywhere) && CAN_TALK_ANYWHERE;
  const pushToTalk = useVoiceSettings().settings?.inputMode === "pushToTalk";
  const now = useRef(call);
  now.current = call;
  // Not while a call only rings this device.
  const on = !!call && !(call.state === "ringing" && !call.outgoing);
  const id = call?.id;
  /** The system has the talk key: the window leaves it alone. */
  const [system, setSystem] = useState(false);

  // The talk key everywhere, for as long as the call is on.
  useEffect(() => {
    const key = keys.talk;
    if (!on || !pushToTalk || !anywhere || !key) return;
    let live = true;
    api
      .setTalkKeyAnywhere(key)
      .then(() => {
        if (!live) return;
        setSystem(true);
        useCallShortcuts.setState({ anywhereError: null });
      })
      .catch((e: unknown) => {
        if (live) useCallShortcuts.setState({ anywhereError: e instanceof Error ? e.message : String(e) });
      });
    const stop = api.onTalkKey((held) => {
      if (now.current?.microphone) void playSound(held ? "pttOn" : "pttOff");
    });
    return () => {
      live = false;
      stop();
      setSystem(false);
      void api.setTalkKeyAnywhere(null).catch(() => {});
    };
  }, [on, id, keys.talk, pushToTalk, anywhere]);

  useEffect(() => {
    if (!on) return;
    let held = false;
    /** A switch on a modifier alone, pressed and not yet let go: it counts only if nothing else is pressed with it. */
    let pending: "microphone" | "sound" | null = null;
    const toggle = (which: "microphone" | "sound") => {
      const c = now.current;
      if (!c) return;
      if (which === "microphone") void api.setMicrophone(!c.microphone).catch(() => {});
      else void api.setDeafened(!c.deafened).catch(() => {});
    };
    const release = () => {
      if (!held) return;
      held = false;
      talk(false);
      if (now.current?.microphone) void playSound("pttOff");
    };
    const down = (e: KeyboardEvent) => {
      const c = now.current;
      if (!c || e.isComposing || useCallShortcuts.getState().capturing) return;
      if (!e.repeat) pending = null;
      const switched = (["microphone", "sound"] as const).find((which) => {
        const key = keys[which];
        // A key that types is left to the text box you're typing in.
        return key && matches(key, e) && !(typesText(key) && inTextBox(e.target));
      });
      if (switched) {
        if (e.repeat) return;
        if (aloneModifier(keys[switched]!)) pending = switched;
        else {
          e.preventDefault();
          toggle(switched);
        }
      } else if (pushToTalk && !system && keys.talk && holds(keys.talk, e)) {
        // A key that types is left to the text box you're typing in.
        if (typesText(keys.talk) && inTextBox(e.target)) return;
        e.preventDefault();
        if (held || e.repeat) return;
        held = true;
        talk(true);
        if (c.microphone) void playSound("pttOn");
      }
    };
    const up = (e: KeyboardEvent) => {
      if (pending && keys[pending]?.code === e.code) toggle(pending);
      pending = null;
      if (!held || !keys.talk || !releases(keys.talk, e)) return;
      e.preventDefault();
      release();
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    // The key's release never arrives once another window has the keyboard.
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", release);
      release();
    };
  }, [on, id, keys, pushToTalk, system]);
}
