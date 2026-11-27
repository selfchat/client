import { Download, RefreshCw } from "@selfchat/ui/icons";
import { useNavigate } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { cn, pop, spring } from "@selfchat/ui";
import { useUpdates } from "../core/updates";

/**
 * Shows update progress in the titlebar: downloading, then "Restart to
 * update", which installs and reopens the app when clicked.
 */
export function UpdatePill() {
  const { phase, next, atLaunch } = useUpdates();
  const show = !atLaunch && ["downloading", "ready", "installing", "error"].includes(phase) && (phase === "error" || !!next);
  return (
    <AnimatePresence mode="wait" initial={false}>
      {show && (
        <motion.span key={phase} {...pop} className="inline-flex">
          <Pill />
        </motion.span>
      )}
    </AnimatePresence>
  );
}

function Pill() {
  const { phase, next, progress, installNow } = useUpdates();
  const navigate = useNavigate();

  const base = "mr-1 inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[12px] transition-colors";
  if (phase === "downloading") {
    return (
      <span className={cn(base, "border border-line text-muted")} data-tooltip={`Downloading selfchat ${next}`} data-tooltip-side="bottom">
        <Download className="size-3.5" />
        Updating {Math.round(progress * 100)}%
      </span>
    );
  }
  if (phase === "installing") {
    return (
      <span className={cn(base, "bg-volt text-on-volt")}>
        <RefreshCw className="size-3.5 animate-spin" />
        Restarting…
      </span>
    );
  }
  if (phase === "error") {
    return (
      <button
        type="button"
        onClick={() => navigate({ to: "/settings", hash: "about" })}
        className={cn(base, "border border-warning/40 text-warning hover:bg-hover")}
      >
        Update didn't finish
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={() => void installNow()}
      data-tooltip={`selfchat ${next} is ready. Restart to start using it.`}
      data-tooltip-side="bottom"
      className={cn(base, "bg-success font-medium text-on-volt hover:brightness-110")}
    >
      <Download className="size-3.5" />
      Restart to update
    </button>
  );
}

/** Full-window screen while an update found at launch installs. */
export function LaunchUpdateScreen() {
  const { atLaunch, phase, next, progress } = useUpdates();
  if (!atLaunch || !["downloading", "ready", "installing"].includes(phase)) return null;
  return (
    <div className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-4 bg-ground">
      <RefreshCw className="size-8 animate-spin text-volt-text" />
      <p className="font-display text-lg font-semibold tracking-tight">Updating selfchat to {next}</p>
      <div className="h-1.5 w-56 overflow-hidden rounded-full bg-surface-2">
        <motion.div
          className="h-full origin-left bg-volt"
          initial={false}
          animate={{ scaleX: progress }}
          transition={spring.smooth}
        />
      </div>
      <p className="text-[13px] text-faint">{phase === "downloading" ? "Downloading…" : "Installing. selfchat reopens in a moment."}</p>
    </div>
  );
}
