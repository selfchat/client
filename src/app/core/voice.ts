/**
 * How you talk on calls: the voice settings kept by the core, how loud you
 * play each person, and the call's keyboard shortcuts.
 */
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type CallInfo, type VideoSettings, type VoiceSettings } from "./api";
import { playSound } from "./sounds";
import { aloneModifier, holds, matches, releases, typesText } from "../lib/shortcuts";
import { CAN_TALK_ANYWHERE, inTextBox, useShortcuts } from "./shortcuts";
import { setCamera } from "./video";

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

/** Presses and releases of the push to talk key reach the core in order. */
let talking = Promise.resolve();
function talk(held: boolean) {
  talking = talking.then(() => api.setTalking(held)).catch(() => {});
}

/** The call's shortcuts you press once, as opposed to push to talk, which you hold. */
const SWITCHES = ["microphone", "sound", "camera", "hangUp"] as const;
type Switch = (typeof SWITCHES)[number];

/**
 * The call's keyboard shortcuts, while selfchat is the window in front: the
 * microphone, sound and camera switches, ending the call, and holding your
 * key to talk. On a computer the talk key also works while selfchat isn't
 * in front, unless you turned that off. Mount once.
 */

export function useCallKeys(call: CallInfo | null) {
  const keys = useShortcuts((s) => s.keys);
  const anywhere = useShortcuts((s) => s.anywhere) && CAN_TALK_ANYWHERE;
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
        useShortcuts.setState({ anywhereError: null });
      })
      .catch((e: unknown) => {
        if (live) useShortcuts.setState({ anywhereError: e instanceof Error ? e.message : String(e) });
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
    let pending: Switch | null = null;
    const toggle = (which: Switch) => {
      const c = now.current;
      if (!c) return;
      if (which === "microphone") void api.setMicrophone(!c.microphone).catch(() => {});
      else if (which === "sound") void api.setDeafened(!c.deafened).catch(() => {});
      else if (which === "camera") {
        if (c.state === "active") void setCamera(!c.camera).catch(() => {});
      } else void api.hangUp().catch(() => {});
    };
    const release = () => {
      if (!held) return;
      held = false;
      talk(false);
      if (now.current?.microphone) void playSound("pttOff");
    };
    const down = (e: KeyboardEvent) => {
      const c = now.current;
      if (!c || e.isComposing || useShortcuts.getState().capturing) return;
      if (!e.repeat) pending = null;
      const switched = SWITCHES.find((which) => {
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
