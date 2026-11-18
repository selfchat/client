import { Download, RefreshCw } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { cn } from "@selfchat/ui";
import { useUpdates } from "../core/updates";

/**
 * Shows update progress in the titlebar: downloading, then ready (it
 * restarts by itself at a quiet moment, or now if you click).
 */
export function UpdatePill() {
  const { phase, next, progress, installNow } = useUpdates();
  const navigate = useNavigate();
  if (!["downloading", "ready", "installing", "error"].includes(phase) || (phase !== "error" && !next)) return null;

  const base = "mr-1 inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[12px] transition-colors";
  if (phase === "downloading") {
    return (
      <span className={cn(base, "border border-line text-muted")} title={`Downloading selfchat ${next}`}>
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
      title={`selfchat ${next} is downloaded. It restarts by itself when you're not using it, or click to restart now.`}
      className={cn(base, "bg-volt font-medium text-on-volt hover:bg-volt-hover")}
    >
      <RefreshCw className="size-3.5" />
      Update ready · Restart now
    </button>
  );
}
