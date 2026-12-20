/**
 * Pieces of Settings › Voice and video: testing the microphone, and the
 * hint about another app's processed output.
 */
import { useEffect, useState } from "react";
import { api, errorMessage, type MicTestLevels, type VoiceSettings } from "../core/api";
import { useCall } from "../core/queries";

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
