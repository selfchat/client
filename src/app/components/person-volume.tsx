/**
 * How loud one person plays in your group calls: a small card opened by
 * right-clicking them (or clicking, or the keyboard's menu key). The volume
 * is yours alone, kept on this device.
 */
import { SettingsNote } from "./settings-ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { Button, popDown, useFocusTrap } from "@selfchat/ui";
import { usePersonVolumes } from "../core/voice";
import { CallVolume } from "./audio-controls";

export interface VolumeTarget {
  identity: string;
  name: string;
  x: number;
  y: number;
}

const WIDTH = 240;

export function PersonVolume({ at, onClose }: { at: VolumeTarget | null; onClose: () => void }) {
  return createPortal(<AnimatePresence>{at && <VolumeCard key={at.identity} at={at} onClose={onClose} />}</AnimatePresence>, document.body);
}

function VolumeCard({ at, onClose }: { at: VolumeTarget; onClose: () => void }) {
  const volumes = usePersonVolumes();
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: at.x, top: at.y });
  useFocusTrap(box, true);
  // Kept on screen.
  useLayoutEffect(() => {
    const height = box.current?.offsetHeight ?? 0;
    setPos({ left: Math.max(8, Math.min(at.x, window.innerWidth - WIDTH - 8)), top: Math.max(8, Math.min(at.y, window.innerHeight - height - 8)) });
  }, [at.x, at.y]);
  useEffect(() => {
    box.current?.querySelector("input")?.focus({ preventScroll: true });
    window.addEventListener("resize", onClose);
    const outside = (e: Event) => !box.current?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("resize", onClose);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [onClose]);
  const value = volumes.of(at.identity);
  return (
    <motion.div
      {...popDown}
      ref={box}
      role="dialog"
      aria-label={`${at.name}'s volume`}
      tabIndex={-1}
      style={{ ...pos, width: WIDTH, transformOrigin: "top left" }}
      className="fixed z-50 flex max-h-[calc(100dvh-16px)] max-w-[calc(100vw-16px)] overflow-auto flex-col gap-2 rounded-xl border border-line bg-canvas p-3 shadow-pane"
      onContextMenu={(e) => e.preventDefault()}
    >
      <CallVolume label={`${at.name}'s volume`} value={value} onChange={(v) => volumes.set(at.identity, v)} />
      <SettingsNote>Only changes what you hear.</SettingsNote>
      <div className="flex gap-2">
        <Button size="sm" className="flex-1" aria-pressed={value === 0} onClick={() => volumes.toggle(at.identity)}>
          {value === 0 ? "Unmute" : "Mute"}
        </Button>
        <Button size="sm" variant="ghost" className="flex-1" disabled={value === 100} onClick={() => volumes.set(at.identity, 100)}>
          Back to 100%
        </Button>
      </div>
    </motion.div>
  );
}
