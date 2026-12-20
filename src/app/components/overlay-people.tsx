/** The people in your call as the in-game overlay shows them: over a game, and in the preview in Settings › Games. */
import { AnimatePresence, motion } from "motion/react";
import { Avatar, SpeakingRing, arrive, cn, spring } from "@selfchat/ui";
import { MicOff, VolumeOff } from "@selfchat/ui/icons";
import type { OverlayView } from "../core/bindings";
import { overlayPeople, type Talking } from "../lib/overlay";

/** Slowly, so a pause between words doesn't make a name blink. */
const LEAVE = { opacity: 0, transition: { duration: 0.4, delay: 0.5 } };

export function OverlayPeople({ view, talking, className }: { view: OverlayView; talking: Talking; className?: string }) {
  const { people, more } = overlayPeople(view, talking);
  const right = view.corner === "topRight" || view.corner === "bottomRight";
  const bottom = view.corner === "bottomLeft" || view.corner === "bottomRight";
  return (
    // Always the dark look: it sits on a game, not on the app's theme.
    <ul data-theme="graphite" className={cn("flex flex-col gap-1.5 overflow-hidden text-fg", right ? "items-end" : "items-start", bottom && "justify-end", className)}>
      <AnimatePresence initial={false}>
        {people.map((p) => (
          <motion.li
            key={p.id}
            layout="position"
            transition={spring.smooth}
            {...arrive}
            exit={LEAVE}
            className={cn("flex max-w-full items-center gap-2", right && "flex-row-reverse")}
          >
            <span className="relative m-1 flex shrink-0">
              <SpeakingRing on={p.talks} size="sm" />
              <Avatar name={p.name} color={p.color} src={p.avatar} size="sm" className={p.talks ? undefined : "opacity-75"} />
            </span>
            <span className={cn("flex min-w-0 items-center gap-1.5 rounded-lg bg-ground/80 px-2 py-0.5 text-[13px] font-medium", !p.talks && "text-muted")}>
              <span className="truncate">{p.name}</span>
              {p.deafened ? <VolumeOff aria-label="Sound off" className="size-3.5 shrink-0 text-danger" /> : p.muted && <MicOff aria-label="Microphone off" className="size-3.5 shrink-0 text-danger" />}
            </span>
          </motion.li>
        ))}
        {more > 0 && (
          <motion.li key="more" layout="position" exit={{ opacity: 0 }} className="mx-1 rounded-lg bg-ground/80 px-2 py-0.5 text-[12px] text-muted">
            {more} more
          </motion.li>
        )}
      </AnimatePresence>
    </ul>
  );
}
