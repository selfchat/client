import { useMenuPosition } from "@selfchat/ui";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRight, HeadphoneOff, Headphones, LogOut, Mic, MicOff, Pencil, Settings as SettingsIcon, Smile } from "@selfchat/ui/icons";
import { RemoveDeviceDialog } from "./remove-device";
import { Avatar, Button, cn, ease, popUp, Shimmer } from "@selfchat/ui";
import { api, type Presence, type UserStatus } from "../core/api";
import { useAppState, useCallSwitches, useNetworkStatus, useSetStatus } from "../core/queries";
import { useIdle } from "../core/presence";
import { useMyGame } from "./member-doing";
import { CustomStatusDialog, statusText } from "./custom-status";

const MINUTE = 60 * 1000;
const DURATIONS: { label: string; ms: number | null }[] = [
  { label: "For 15 minutes", ms: 15 * MINUTE },
  { label: "For 1 hour", ms: 60 * MINUTE },
  { label: "For 8 hours", ms: 8 * 60 * MINUTE },
  { label: "For 24 hours", ms: 24 * 60 * MINUTE },
  { label: "For 3 days", ms: 3 * 24 * 60 * MINUTE },
  { label: "Until I change it", ms: null },
];

const OPTIONS: { status: UserStatus; label: string; hint?: string }[] = [
  { status: "online", label: "Online" },
  { status: "away", label: "Away" },
  { status: "doNotDisturb", label: "Do not disturb", hint: "You won't get notifications" },
  { status: "invisible", label: "Invisible", hint: "You'll appear offline, and still get messages" },
];

/** The small shape for each status, like the dot on your avatar. */
export function StatusIcon({ status, className }: { status: UserStatus | Presence; className?: string }) {
  const base = cn("inline-block size-2.5 shrink-0 rounded-full", className);
  if (status === "online") return <span className={cn(base, "bg-success")} />;
  if (status === "away") return <span className={cn(base, "bg-warning")} />;
  if (status === "doNotDisturb" || status === "busy")
    return (
      <span className={cn(base, "relative bg-danger")}>
        <span className="absolute inset-x-[2px] top-1/2 h-[2px] -translate-y-1/2 rounded bg-pane" />
      </span>
    );
  return <span className={cn(base, "border-2 border-faint")} />;
}

/** Your status as the avatar's dot shows it. */
const AVATAR_STATUS: Record<UserStatus, "online" | "away" | "busy" | "offline"> = {
  online: "online",
  away: "away",
  doNotDisturb: "busy",
  invisible: "offline",
};

/** Your status right now, allowing for an end time and being idle. */
export function useMyStatus(): { status: UserStatus; shown: UserStatus; until: number | null } {
  const settings = useAppState().data?.settings;
  const idle = useIdle();
  const expired = settings?.statusUntil != null && settings.statusUntil <= Date.now();
  const status: UserStatus = !settings || expired ? "online" : settings.status;
  const shown: UserStatus = status === "online" && idle ? "away" : status;
  return { status, shown, until: expired ? null : (settings?.statusUntil ?? null) };
}

function untilText(until: number | null) {
  if (!until) return null;
  const mins = Math.round((until - Date.now()) / MINUTE);
  if (mins < 60) return `for ${Math.max(mins, 1)} more min`;
  if (mins < 24 * 60) return `until ${new Date(until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  return `until ${new Date(until).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}`;
}

/** Your card in the bottom left: click for the status menu. */
/** A switch that's off: muted, or sound off. */
const off = "bg-danger/15 text-danger hover:bg-danger/25";

export function MeCard() {
  const state = useAppState().data;
  const net = useNetworkStatus().data;
  const { status, shown, until } = useMyStatus();
  const game = useMyGame();
  const [open, setOpen] = useState(false);
  const [sub, setSub] = useState<UserStatus | null>(null);
  const setStatus = useSetStatus();
  const navigate = useNavigate();
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const placeMenu = useMenuPosition("above", ref, menuRef);
  const placeSub = useMenuPosition("side");
  const [editingStatus, setEditingStatus] = useState(false);
  const switches = useCallSwitches().data;
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !menuRef.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!state?.profile) return null;
  const choose = (s: UserStatus, ms: number | null) => {
    setStatus.mutate({ status: s, until: ms ? Date.now() + ms : null });
    setOpen(false);
    setSub(null);
  };
  const label = OPTIONS.find((o) => o.status === shown)!.label;
  const custom = statusText(state.profile.status);
  const line = !net?.started
    ? "Connecting…"
    : !net.online
      ? "Offline · messages will wait"
      : [label, untilText(until)].filter(Boolean).join(" ");

  return (
    // Lit in your own colour; its small print a shade stronger to read on it.
    <div
      ref={ref}
      className="group/me glow relative border-t border-line"
      style={{ "--glow": state.profile.color, "--sc-faint": "var(--sc-muted)" } as CSSProperties}
    >
      {createPortal(
        <AnimatePresence>
        {open && (
        <motion.div
          key="status-menu"
          {...popUp}
          ref={placeMenu}
          role="menu"
          style={{ position: "fixed", transformOrigin: "bottom left" }}
          className="z-50 w-[264px] rounded-xl border border-line bg-canvas p-1.5 shadow-pane"
        >
          <button
            type="button"
            role="menuitem"
            onMouseEnter={() => setSub(null)}
            onClick={() => {
              setOpen(false);
              setEditingStatus(true);
            }}
            className="mb-1 flex w-full items-center gap-2.5 rounded-lg border border-line px-2.5 py-2 text-left text-[13px] hover:bg-hover"
          >
            {custom ? (
              <span className="min-w-0 flex-1 truncate">{custom}</span>
            ) : (
              <>
                <Smile className="size-4 text-faint" />
                <span className="flex-1 text-muted">Set a custom status</span>
              </>
            )}
            {custom && <Pencil className="size-3.5 text-faint" />}
          </button>
          {OPTIONS.map((o) => (
            <div key={o.status} className="relative" onMouseEnter={() => setSub(o.status === "online" ? null : o.status)}>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={status === o.status}
                onClick={() => (o.status === "online" ? choose("online", null) : setSub(o.status))}
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-hover",
                  sub === o.status && "bg-hover",
                )}
              >
                <StatusIcon status={o.status} />
                <span className="min-w-0 flex-1">
                  <span className={cn("block text-[13.5px]", status === o.status && "font-medium")}>{o.label}</span>
                  {o.hint && <span className="block text-[11.5px] text-faint">{o.hint}</span>}
                </span>
                {o.status !== "online" && <ChevronRight className="size-4 text-faint" />}
              </button>
              {sub === o.status && o.status !== "online" && (
                <motion.div
                  initial={{ opacity: 0, x: -4 }}
                  animate={{ opacity: 1, x: 0, transition: ease }}
                  ref={placeSub}
                  role="menu"
                  className="absolute top-0 left-full z-50 ml-1.5 w-44 rounded-xl border border-line bg-canvas p-1.5 shadow-pane">
                  {DURATIONS.map((d) => (
                    <button
                      key={d.label}
                      type="button"
                      role="menuitem"
                      onClick={() => choose(o.status, d.ms)}
                      className="block w-full rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-hover"
                    >
                      {d.label}
                    </button>
                  ))}
                </motion.div>
              )}
            </div>
          ))}
          <div className="my-1 h-px bg-line" />
          <button
            type="button"
            role="menuitem"
            onMouseEnter={() => setSub(null)}
            onClick={() => {
              setOpen(false);
              void navigate({ to: "/settings", hash: "profile" });
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13.5px] hover:bg-hover"
          >
            <Pencil className="size-4 text-faint" /> Edit profile
          </button>
          <button
            type="button"
            role="menuitem"
            onMouseEnter={() => setSub(null)}
            onClick={() => {
              setOpen(false);
              void navigate({ to: "/settings" });
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13.5px] hover:bg-hover"
          >
            <SettingsIcon className="size-4 text-faint" /> Settings
          </button>
          <div className="my-1 h-px bg-line" />
          <button
            type="button"
            role="menuitem"
            onMouseEnter={() => setSub(null)}
            onClick={() => {
              setOpen(false);
              setSigningOut(true);
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13.5px] text-danger hover:bg-danger/10"
          >
            <LogOut className="size-4" /> Sign out…
          </button>
        </motion.div>
        )}
        </AnimatePresence>,
          document.body,
        )}
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen((o) => !o);
          setSub(null);
        }}
        className="flex w-full items-center gap-2.5 py-2.5 pr-26 pl-3 text-left hover:bg-hover"
      >
        {/* The same status dot as everyone else's avatar. */}
        <Avatar
          name={state.profile.name}
          color={state.profile.color}
          src={state.profile.avatar}
          size="sm"
          status={net?.online === false ? "offline" : AVATAR_STATUS[shown]}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium">{state.profile.name}</span>
          <span className="block truncate text-[11.5px] text-faint">
            <Shimmer active={!net?.started}>{net?.online && game ? `Playing ${game.title}` : net?.online && custom ? custom : line}</Shimmer>
          </span>
        </span>
      </button>
      <div className="absolute top-1/2 right-3 flex -translate-y-1/2 items-center gap-0.5">
        {/* Your microphone and sound, in a call or for the next one. They
            show while off, so you can see you're muted, and on hover. */}
        {switches && (
          <>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-pressed={!switches.microphone}
              aria-label={switches.microphone ? "Mute microphone" : "Unmute microphone"}
              data-tooltip={switches.microphone ? "Mute microphone" : "Unmute microphone"}
              onClick={() => void api.setMicrophone(!switches.microphone).catch(() => {})}
              className={cn(
                switches.microphone ? "opacity-0 group-hover/me:opacity-100 focus-visible:opacity-100" : off,
              )}
            >
              {switches.microphone ? <Mic /> : <MicOff />}
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-pressed={switches.deafened}
              aria-label={switches.deafened ? "Turn on sound" : "Turn off sound"}
              data-tooltip={switches.deafened ? "Turn on sound" : "Turn off sound"}
              onClick={() => void api.setDeafened(!switches.deafened).catch(() => {})}
              className={cn(!switches.deafened ? "opacity-0 group-hover/me:opacity-100 focus-visible:opacity-100" : off)}
            >
              {switches.deafened ? <HeadphoneOff /> : <Headphones />}
            </Button>
          </>
        )}
        {/* Settings in one click; the rest of the card opens your status. */}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Settings"
          data-tooltip="Settings"
          onClick={() => {
            setOpen(false);
            void navigate({ to: "/settings" });
          }}
        >
          <SettingsIcon />
        </Button>
      </div>
      <CustomStatusDialog open={editingStatus} current={state.profile.status ?? null} onClose={() => setEditingStatus(false)} />
      <RemoveDeviceDialog open={signingOut} onClose={() => setSigningOut(false)} />
    </div>
  );
}
