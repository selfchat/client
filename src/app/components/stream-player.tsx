/**
 * The stream you're watching, small, while you're on another page: a player
 * in a corner of the window that you can drag to any corner. Click it to go
 * back to the call with it large; × stops watching it. With several, arrows
 * switch between them. Mount once, in the app's frame.
 */
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, animate, motion, useMotionValue } from "motion/react";
import { ChevronLeft, ChevronRight, Maximize2, Volume2, VolumeOff, X } from "@selfchat/ui/icons";
import { cn, pop, spring } from "@selfchat/ui";
import type { CallInfo } from "../core/api";
import { useCallShownAt } from "../core/call-places";
import { useCall } from "../core/queries";
import { streamKey, usePersonVolumes } from "../core/voice";
import { focusOn, forCall, stopWatching, useWatching, watchedOf } from "../core/watching";
import { PersonVideo } from "./call";
import { useCallNames, useGoToCall } from "./call-dock";
import { LiveBadge } from "./game-activity";

type Corner = "top-left" | "top-right" | "bottom-left" | "bottom-right";
const CORNER_KEY = "selfchat-stream-player-corner";
const WIDTH = 320;
const HEIGHT = 180;
/** Room left around it: the title bar above, the window's edges. */
const EDGE = { top: 52, side: 16, bottom: 16 };

function savedCorner(): Corner {
  const c = localStorage.getItem(CORNER_KEY);
  return c === "top-left" || c === "top-right" || c === "bottom-left" ? c : "bottom-right";
}

function cornerAt(corner: Corner, width: number) {
  return {
    x: corner.endsWith("left") ? EDGE.side : window.innerWidth - width - EDGE.side,
    y: corner.startsWith("top") ? EDGE.top : window.innerHeight - (width * HEIGHT) / WIDTH - EDGE.bottom,
  };
}

export function StreamPlayer() {
  const call = useCall().data ?? null;
  // Another call starts afresh.
  useEffect(() => forCall(call?.id ?? null), [call?.id]);
  const viewOpen = useCallShownAt("view");
  const watching = useWatching();
  const live = call?.state === "active" ? call.people.filter((p) => p.screen).map((p) => p.identity) : [];
  const { streams, focus } = watchedOf(watching, live);
  const shown = !viewOpen && !!call && streams.length > 0 && !watching.camera;
  return <AnimatePresence>{shown && call && <Player key="player" call={call} streams={streams} focus={focus ?? streams[0]!} />}</AnimatePresence>;
}

function Player({ call, streams, focus }: { call: CallInfo; streams: string[]; focus: string }) {
  const name = useCallNames(call);
  const go = useGoToCall(call);
  const volumes = usePersonVolumes();
  const [corner, setCorner] = useState(savedCorner);
  const width = Math.min(WIDTH, Math.round(window.innerWidth * 0.4));
  const start = cornerAt(corner, width);
  const x = useMotionValue(start.x);
  const y = useMotionValue(start.y);
  const dragged = useRef(false);
  const moveTo = (c: Corner) => {
    const at = cornerAt(c, width);
    void animate(x, at.x, spring.smooth);
    void animate(y, at.y, spring.smooth);
  };
  useEffect(() => {
    const keep = () => moveTo(corner);
    window.addEventListener("resize", keep);
    return () => window.removeEventListener("resize", keep);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  const index = Math.max(0, streams.indexOf(focus));
  const who = name(focus);
  const sound = !!call.sounds;
  const muted = volumes.of(streamKey(focus)) === 0;
  const back = () => {
    if (dragged.current) return;
    focusOn(focus);
    go();
  };
  const step = (by: number) => focusOn(streams[(index + by + streams.length) % streams.length]!);
  return (
    <motion.div
      {...pop}
      role="region"
      aria-label={`${who}'s stream`}
      drag
      dragMomentum={false}
      dragElastic={0}
      onDragStart={() => (dragged.current = true)}
      onDragEnd={() => {
        // To the nearest corner, remembered for next time.
        const mid = { x: x.get() + width / 2, y: y.get() + (width * HEIGHT) / WIDTH / 2 };
        const next: Corner = `${mid.y < window.innerHeight / 2 ? "top" : "bottom"}-${mid.x < window.innerWidth / 2 ? "left" : "right"}`;
        setCorner(next);
        localStorage.setItem(CORNER_KEY, next);
        moveTo(next);
        setTimeout(() => (dragged.current = false), 0);
      }}
      style={{ x, y, width, transformOrigin: corner.replace("-", " ") }}
      className="group fixed top-0 left-0 z-40 aspect-video cursor-grab overflow-hidden rounded-2xl border border-line-strong/40 bg-black shadow-pop active:cursor-grabbing"
    >
      <button type="button" aria-label={`Back to ${who}'s stream`} onClick={back} className="absolute inset-0">
        <PersonVideo key={focus} identity={focus} name={who} track="screen" />
      </button>
      {/* Its name and buttons, while you point at it or move through it with the keyboard. */}
      <div className="pointer-events-none absolute inset-0 flex flex-col justify-between bg-gradient-to-b from-black/70 via-transparent to-black/60 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100">
        <div className="flex items-center gap-2 p-2">
          <LiveBadge small />
          <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-white">{who}</span>
        </div>
        <div className="flex items-center gap-1 p-2">
          {streams.length > 1 && (
            <div className="pointer-events-auto flex items-center gap-0.5 rounded-lg border border-white/15 bg-black/80 p-0.5 shadow-pop backdrop-blur-md">
              <PlayerButton label="Previous stream" onClick={() => step(-1)}>
                <ChevronLeft className="size-3.5" />
              </PlayerButton>
              <span className="text-[11.5px] text-white/80 tabular-nums">
                {index + 1} of {streams.length}
              </span>
              <PlayerButton label="Next stream" onClick={() => step(1)}>
                <ChevronRight className="size-3.5" />
              </PlayerButton>
            </div>
          )}
          <span className="flex-1" />
          {/* Its controls together in the bottom right corner, as on the big stream. */}
          <div role="toolbar" aria-label="Stream controls" className="pointer-events-auto flex items-center gap-0.5 rounded-lg border border-white/15 bg-black/80 p-0.5 shadow-pop backdrop-blur-md">
            {sound && (
              <PlayerButton label={muted ? "Unmute their stream" : "Mute their stream"} onClick={() => volumes.toggle(streamKey(focus))} className={cn(muted && "text-danger")}>
                {muted ? <VolumeOff className="size-3.5" /> : <Volume2 className="size-3.5" />}
              </PlayerButton>
            )}
            <PlayerButton label="Back to the stream" onClick={back}>
              <Maximize2 className="size-3.5" />
            </PlayerButton>
            <PlayerButton label="Stop watching" onClick={() => stopWatching(focus)} className="hover:bg-danger-fill hover:text-on-danger">
              <X className="size-3.5" />
            </PlayerButton>
          </div>
        </div>
      </div>
    </motion.div>
  );
}

function PlayerButton({ label, onClick, className, children }: { label: string; onClick: () => void; className?: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      data-tooltip={label}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClick}
      className={cn("pointer-events-auto flex size-7 items-center justify-center rounded-md text-white hover:bg-white/15", className)}
    >
      {children}
    </button>
  );
}
