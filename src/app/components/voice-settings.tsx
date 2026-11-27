/**
 * Pieces of Settings › Voice and video: choosing a keyboard shortcut,
 * testing the microphone, and the hint about another app's processed output.
 */
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { X } from "@selfchat/ui/icons";
import { Button, cn, collapse } from "@selfchat/ui";
import { api, errorMessage, type MicTestLevels, type VoiceSettings } from "../core/api";
import { useCall } from "../core/queries";
import { PLATFORM, useCallShortcuts } from "../core/voice";
import { fromEvent, refusal, shortcutLabel, type Shortcut, type ShortcutName } from "../lib/shortcuts";

const MODIFIER_KEY = /^(Control|Alt|Shift|Meta)(Left|Right)$/;

/**
 * A shortcut with a button to choose it: press the button, then the keys.
 * `hold` is a key you hold down (a modifier on its own will do).
 */
export function ShortcutRecorder({ name, label, hold = false }: { name: ShortcutName; label: string; hold?: boolean }) {
  const shortcut = useCallShortcuts((s) => s.keys[name]);
  const set = useCallShortcuts((s) => s.set);
  const setCapturing = useCallShortcuts((s) => s.setCapturing);
  const [recording, setRecording] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** A modifier pressed on its own, chosen once it's let go. */
  const alone = useRef<Shortcut | null>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!recording) return;
    setCapturing(true);
    alone.current = null;
    const choose = (s: Shortcut) => {
      const why = refusal(s, hold ? "hold" : "press", PLATFORM);
      setProblem(why);
      if (why) return;
      set(name, s);
      setRecording(false);
    };
    const down = (e: KeyboardEvent) => {
      // Tab moves on, as everywhere.
      if (e.code === "Tab") return setRecording(false);
      e.preventDefault();
      e.stopPropagation();
      if (e.code === "Escape") {
        setProblem(null);
        return setRecording(false);
      }
      if (e.repeat) return;
      if (MODIFIER_KEY.test(e.code)) {
        alone.current = fromEvent(e);
      } else {
        alone.current = null;
        choose(fromEvent(e));
      }
    };
    const up = (e: KeyboardEvent) => {
      e.preventDefault();
      if (alone.current?.code === e.code) choose(alone.current);
      alone.current = null;
    };
    const elsewhere = (e: PointerEvent) => !button.current?.contains(e.target as Node) && setRecording(false);
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("pointerdown", elsewhere);
    return () => {
      setCapturing(false);
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("pointerdown", elsewhere);
    };
  }, [recording, hold, name, set, setCapturing]);

  const text = shortcut ? shortcutLabel(shortcut, PLATFORM) : null;
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-1">
        <Button
          ref={button}
          size="sm"
          aria-label={recording ? `Press the keys for ${label}` : `${label}: ${text ?? "no shortcut"}. Change`}
          className={cn("min-w-32 font-mono", recording && "border-volt/70 text-volt-text", !text && !recording && "font-sans text-muted")}
          onClick={() => {
            setProblem(null);
            setRecording((r) => !r);
          }}
        >
          {recording ? (hold ? "Press a key…" : "Press the keys…") : (text ?? "Choose a key")}
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label={`Remove the shortcut for ${label}`} data-tooltip="Remove" disabled={!shortcut} onClick={() => set(name, null)}>
          <X />
        </Button>
      </div>
      <AnimatePresence initial={false}>
        {problem && recording && (
          <motion.p key="why" {...collapse} role="alert" className="max-w-56 overflow-hidden text-right text-[12px] text-danger">
            {problem}
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
}

/** How often the level meter asks while testing. */
const METER_EVERY_MS = 100;

/**
 * A microphone test: its level, and hearing yourself. Stops when you leave
 * the page or a call starts.
 */
export function useMicTest() {
  const [running, setRunning] = useState(false);
  const [hear, setHearing] = useState(false);
  const [levels, setLevels] = useState<MicTestLevels | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inCall = !!useCall().data;

  useEffect(() => {
    if (!running) return;
    let stop = false;
    const t = setInterval(() => {
      void api.micTestLevels().then((l) => {
        if (stop) return;
        setLevels(l);
        // It stopped by itself: the microphone went away.
        if (!l) setRunning(false);
      });
    }, METER_EVERY_MS);
    return () => {
      stop = true;
      clearInterval(t);
      setLevels(null);
      void api.stopMicTest().catch(() => {});
    };
  }, [running]);

  useEffect(() => {
    if (inCall) setRunning(false);
  }, [inCall]);

  return {
    running,
    hear,
    levels,
    error,
    inCall,
    async start() {
      setError(null);
      try {
        await api.startMicTest(hear);
        setRunning(true);
      } catch (e) {
        setError(errorMessage(e));
      }
    },
    stop: () => setRunning(false),
    setHear(on: boolean) {
      setHearing(on);
      void api.setMicTestHear(on).catch(() => {});
    },
  };
}

/** Every way selfchat changes your microphone's sound, switched off. */
export const processingOff = (v: VoiceSettings) => ({
  ...v.processing,
  noiseSuppression: false,
  echoCancellation: false,
  automaticGain: false,
});

export const processingOn = (v: VoiceSettings) =>
  v.processing.noiseSuppression || v.processing.echoCancellation || v.processing.automaticGain;
