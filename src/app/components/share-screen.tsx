/**
 * Share screen in a call, like the microphone and sound buttons: the button
 * shares at once (the system's own picker chooses a whole screen, an app's
 * window, or a tab where it offers them), and the arrow next to it opens
 * the options: resolution, frame rate, and whether it's for sharp text or
 * smooth motion. Options are kept on this device and apply straight away,
 * also while you're sharing.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronRight, ChevronUp, MonitorUp, MonitorX } from "lucide-react";
import { create } from "zustand";
import { Button, cn, collapse, popDown, popUp } from "@selfchat/ui";
import { chooseScreen, startScreenShare, stopScreenShare, useMyVideo, useScreenShare, type ShareOptions } from "../core/video";
import { cameraPlatform } from "../lib/camera";
import type { CallInfo } from "../core/api";

const RESOLUTIONS = [
  { value: 0, label: "Native resolution" },
  { value: 2160, label: "4K (2160p)" },
  { value: 1440, label: "1440p" },
  { value: 1080, label: "Full HD (1080p)" },
  { value: 720, label: "HD (720p)" },
];
const FRAME_RATES = [60, 30, 15, 5].map((f) => ({ value: f, label: `${f} frames a second` }));
const KINDS = [
  { value: 0, label: "Text and detail" },
  { value: 1, label: "Motion and video" },
];

const KEY = "selfchat-share-options";
const DEFAULTS: ShareOptions = { maxHeight: 1080, maxFps: 30, motion: false };

function load(): ShareOptions {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<ShareOptions> | null;
    return { ...DEFAULTS, ...saved };
  } catch {
    return DEFAULTS;
  }
}

/** How you share your screen, kept on this device. */
export const useShareOptions = create<{ options: ShareOptions; set: (patch: Partial<ShareOptions>) => void }>((set, get) => ({
  options: load(),
  set: (patch) => {
    const options = { ...get().options, ...patch };
    set({ options });
    try {
      localStorage.setItem(KEY, JSON.stringify(options));
    } catch {
      // Kept for this session only.
    }
    applyWhileSharing(options);
  },
}));

/** New options while you're sharing: the picture changes without choosing again. */
function applyWhileSharing(options: ShareOptions) {
  const { stream } = useScreenShare.getState();
  const track = stream?.getVideoTracks()[0];
  if (!stream || !track) return;
  track.contentHint = options.motion ? "motion" : "detail";
  void track
    .applyConstraints({
      frameRate: { ideal: options.maxFps, max: options.maxFps },
      ...(options.maxHeight > 0 ? { height: { ideal: options.maxHeight, max: options.maxHeight } } : {}),
    })
    .catch(() => {});
  useScreenShare.setState({ options });
}

/** Where to allow screen recording, when the system refused. */
function refusedText(): string {
  const p = cameraPlatform(navigator.userAgent, navigator.maxTouchPoints > 1);
  if (p === "mac") return "selfchat isn't allowed to record your screen. Allow it in System Settings › Privacy & Security › Screen & System Audio Recording, then open selfchat again.";
  if (p === "linux") return "Your screen couldn't be shared. Check your desktop's screen sharing settings, then try again.";
  if (p === "ios" || p === "android") return "This device doesn't let selfchat share its screen yet.";
  return "Your screen couldn't be shared. Check your system's privacy settings, then try again.";
}

/** Shares your screen with your options: the system asks what to share. */
export async function shareScreen() {
  const options = useShareOptions.getState().options;
  try {
    const stream = await chooseScreen(options);
    await startScreenShare(stream, options);
  } catch (e) {
    const name = (e as { name?: string }).name;
    const message = String((e as Error).message ?? "").toLowerCase();
    // Closing the picker isn't an error.
    if (name === "AbortError" || (name === "NotAllowedError" && (message.includes("cancel") || message.includes("dismiss")))) return;
    useMyVideo.getState().set({ error: name === "NotAllowedError" || name === "SecurityError" ? refusedText() : (e as Error).message || refusedText() });
  }
}

/** Whether this window can share a screen at all. */
export const CAN_SHARE_SCREEN = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getDisplayMedia;

/** Share screen (or Stop sharing), with its options behind the arrow. */
export function ShareControl({ call, big = false, above = false }: { call: CallInfo; big?: boolean; above?: boolean }) {
  const sharing = !!call.screen;
  const size = big ? "icon" : "icon-sm";
  return (
    <span className="flex">
      <Button
        variant={big ? "secondary" : "ghost"}
        size={size}
        aria-pressed={sharing}
        aria-label={sharing ? "Stop sharing" : "Share screen"}
        data-tooltip={sharing ? "Stop sharing" : "Share screen"}
        disabled={call.state !== "active"}
        className={cn("rounded-r-none", sharing && "bg-volt-soft text-volt-text")}
        onClick={() => void (sharing ? stopScreenShare() : shareScreen())}
      >
        {sharing ? <MonitorX /> : <MonitorUp />}
      </Button>
      <ShareMenu call={call} big={big} above={above} />
    </span>
  );
}

type Section = "resolution" | "fps" | "kind" | null;

function ShareMenu({ call, big, above }: { call: CallInfo; big: boolean; above: boolean }) {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<Section>(null);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number } | null>(null);
  const ref = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const { options, set } = useShareOptions();
  const sharing = !!call.screen;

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

  const WIDTH = 280;
  const toggle = () => {
    const r = ref.current?.getBoundingClientRect();
    if (r) {
      const left = Math.min(Math.max(8, r.left + r.width / 2 - WIDTH / 2), window.innerWidth - WIDTH - 8);
      setPos(above ? { bottom: window.innerHeight - r.top + 6, left } : { top: r.bottom + 6, left });
    }
    setSection(null);
    setOpen((o) => !o);
  };

  const rows: { id: Exclude<Section, null>; title: string; value: number; choices: { value: number; label: string }[]; pick: (v: number) => void }[] = [
    { id: "resolution", title: "Resolution", value: options.maxHeight, choices: RESOLUTIONS, pick: (v) => set({ maxHeight: v }) },
    { id: "fps", title: "Frame rate", value: options.maxFps, choices: FRAME_RATES, pick: (v) => set({ maxFps: v }) },
    { id: "kind", title: "Best for", value: options.motion ? 1 : 0, choices: KINDS, pick: (v) => set({ motion: v === 1 }) },
  ];

  return (
    <>
      <Button
        ref={ref}
        variant={big ? "secondary" : "ghost"}
        size={big ? "icon" : "icon-sm"}
        aria-label="Screen sharing options"
        aria-expanded={open}
        aria-haspopup="menu"
        data-tooltip="Screen sharing options"
        data-tooltip-side={above ? undefined : "bottom"}
        className={cn("rounded-l-none text-muted", big ? "w-6 border-l-0" : "w-4")}
        onClick={toggle}
      >
        <ChevronUp className={cn("size-3.5! transition-transform", open === above && "rotate-180")} />
      </Button>
      {createPortal(
        <AnimatePresence>
          {open && pos && (
            <motion.div
              {...(above ? popUp : popDown)}
              ref={menuRef}
              role="menu"
              aria-label="Screen sharing options"
              style={{ position: "fixed", ...pos, width: WIDTH, transformOrigin: above ? "bottom center" : "top center" }}
              className="z-50 max-h-[calc(100vh-5rem)] overflow-y-auto rounded-xl border border-line bg-pane p-1.5 shadow-pane"
            >
              <button
                type="button"
                role="menuitem"
                disabled={call.state !== "active"}
                onClick={() => {
                  setOpen(false);
                  void (sharing ? stopScreenShare() : shareScreen());
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-hover disabled:opacity-50"
              >
                {sharing ? <MonitorX className="size-4 text-muted" /> : <MonitorUp className="size-4 text-muted" />}
                <span className="min-w-0 flex-1 truncate">{sharing ? "Stop sharing" : "Share screen…"}</span>
              </button>
              <div className="my-1.5 h-px bg-line" />
              {rows.map((row) => (
                <div key={row.id}>
                  <button
                    type="button"
                    aria-expanded={section === row.id}
                    onClick={() => setSection((s) => (s === row.id ? null : row.id))}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-hover"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-medium">{row.title}</span>
                      <span className="block truncate text-[11.5px] text-muted">{row.choices.find((c) => c.value === row.value)?.label}</span>
                    </span>
                    <ChevronRight className={cn("size-4 shrink-0 text-muted transition-transform", section === row.id && "rotate-90")} />
                  </button>
                  <AnimatePresence initial={false}>
                    {section === row.id && (
                      <motion.div key="list" {...collapse} className="overflow-hidden">
                        <div role="group" aria-label={row.title} className="py-0.5 pl-2">
                          {row.choices.map((c) => (
                            <button
                              key={c.value}
                              type="button"
                              role="menuitemradio"
                              aria-checked={c.value === row.value}
                              onClick={() => {
                                row.pick(c.value);
                                setSection(null);
                              }}
                              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-hover"
                            >
                              <span className="min-w-0 flex-1 truncate">{c.label}</span>
                              {c.value === row.value && <Check className="size-4 shrink-0 text-volt-text" />}
                            </button>
                          ))}
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              ))}
              <p className="px-2.5 pt-1.5 pb-1 text-[11.5px] text-faint">
                {options.motion ? "Smooth for videos and games; lowers sharpness first on a slow connection." : "Keeps text sharp; lowers the frame rate first on a slow connection."}{" "}
                Encoded on your graphics card where it can.
              </p>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}
