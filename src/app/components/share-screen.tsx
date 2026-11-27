/**
 * Share screen in a call, like the microphone and sound buttons: the button
 * opens selfchat's own picker (a whole screen or one app's window, with
 * thumbnails and the options), or the system's picker where selfchat can't
 * list them yet. The arrow next to it opens the options: resolution, frame
 * rate, and whether it's for sharp text or smooth motion. Options are kept
 * on this device and apply straight away, also while you're sharing.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { AppWindow, Check, ChevronRight, ChevronUp, Monitor, MonitorUp, MonitorX } from "lucide-react";
import { create } from "zustand";
import { Button, Dialog, Select, Spinner, cn, collapse, popDown, popUp, spring } from "@selfchat/ui";
import { chooseScreen, startScreenShare, stopScreenShare, useMyVideo, useScreenShare, type ShareOptions } from "../core/video";
import { cameraPlatform } from "../lib/camera";
import { api, type CallInfo, type CaptureSource } from "../core/api";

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

/** Shares your screen with your options: selfchat's picker asks what to share, or the system's where it must. */
export async function shareScreen() {
  const sources = await api.captureSources().catch(() => null);
  if (sources) {
    usePicker.setState({ open: true });
    return;
  }
  const options = useShareOptions.getState().options;
  try {
    const stream = await chooseScreen(options);
    await startScreenShare(stream, options);
  } catch (e) {
    shareFailed(e);
  }
}

/** Shares the screen or window you chose in selfchat's picker. */
async function shareSource(id: string) {
  const options = useShareOptions.getState().options;
  try {
    const stream = await api.captureSource(id, options.maxHeight, options.maxFps);
    const track = stream.getVideoTracks()[0];
    if (track) track.contentHint = options.motion ? "motion" : "detail";
    await startScreenShare(stream, options);
  } catch (e) {
    shareFailed(e);
  }
}

/** Says why sharing failed; closing a picker isn't an error. */
function shareFailed(e: unknown) {
  const name = (e as { name?: string }).name;
  const message = String((e as Error).message ?? "").toLowerCase();
  // Closing the picker isn't an error.
  if (name === "AbortError" || (name === "NotAllowedError" && (message.includes("cancel") || message.includes("dismiss")))) return;
  useMyVideo.getState().set({ error: name === "NotAllowedError" || name === "SecurityError" ? refusedText() : (e as Error).message || refusedText() });
}

/** Whether selfchat's own picker is open. */
const usePicker = create<{ open: boolean }>(() => ({ open: false }));

/** How often the thumbnails catch up while the picker is open. */
const REFRESH_MS = 2000;

/**
 * selfchat's own picker: your screens and app windows with live
 * thumbnails, and how to share them. Mount once; `shareScreen` opens it.
 */
export function ScreenPicker() {
  const open = usePicker((s) => s.open);
  const close = () => usePicker.setState({ open: false });
  const [sources, setSources] = useState<CaptureSource[] | null>(null);
  const [tab, setTab] = useState<CaptureSource["kind"]>("screen");
  const [chosen, setChosen] = useState<string | null>(null);
  const { options, set } = useShareOptions();

  useEffect(() => {
    if (!open) return;
    setSources(null);
    setChosen(null);
    setTab("screen");
    let live = true;
    const load = () =>
      void api
        .captureSources()
        .then((s) => {
          if (!live || !s) return;
          setSources(s);
          // The main screen is ready to share straight away.
          setChosen((c) => c ?? s.find((x) => x.primary)?.id ?? s[0]?.id ?? null);
        })
        .catch(() => {});
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [open]);

  const list = (sources ?? []).filter((s) => s.kind === tab);
  const count = (kind: CaptureSource["kind"]) => (sources ?? []).filter((s) => s.kind === kind).length;
  const picked = sources?.find((s) => s.id === chosen) ?? null;
  const share = (id: string) => {
    close();
    void shareSource(id);
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Share your screen"
      description="Choose a whole screen or one app's window. Others see only what you choose."
      className="max-w-[760px]"
    >
      <div role="tablist" aria-label="What to share" className="flex w-fit gap-1 rounded-xl bg-surface p-1">
        {(
          [
            ["screen", "Screens", Monitor],
            ["window", "Applications", AppWindow],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={cn(
              "relative isolate flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] whitespace-nowrap transition-colors",
              tab === id ? "font-medium text-fg" : "text-muted hover:text-fg",
            )}
          >
            {tab === id && <motion.span layoutId="share-picker-tab" transition={spring.snappy} className="absolute inset-0 -z-10 rounded-lg bg-surface-2 shadow-sm" />}
            <Icon className="size-4" />
            {label}
            {sources && <span className="text-[11px] text-faint">{count(id)}</span>}
          </button>
        ))}
      </div>

      <div
        role="radiogroup"
        aria-label={tab === "screen" ? "Screens" : "Applications"}
        className="-mx-1 mt-4 grid max-h-[46vh] grid-cols-2 gap-2 overflow-y-auto p-1 sm:grid-cols-3"
      >
        {!sources ? (
          <div className="col-span-full flex justify-center py-16">
            <Spinner />
          </div>
        ) : list.length === 0 ? (
          <p className="col-span-full py-16 text-center text-muted">{tab === "screen" ? "No screens were found." : "No app windows are open."}</p>
        ) : (
          list.map((s) => {
            const on = s.id === chosen;
            return (
              <button
                key={s.id}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => setChosen(s.id)}
                onDoubleClick={() => share(s.id)}
                className={cn("flex min-w-0 flex-col gap-2 rounded-xl p-1.5 text-left transition-colors", on ? "bg-volt-soft" : "hover:bg-hover")}
              >
                <span className={cn("relative aspect-video overflow-hidden rounded-lg bg-black ring-1 ring-line", on && "ring-2 ring-volt")}>
                  <img src={s.thumbnail} alt="" draggable={false} className="h-full w-full object-contain" />
                  {s.primary && <span className="absolute top-1.5 left-1.5 rounded-md bg-black/60 px-1.5 py-0.5 text-[11px] text-white">Main screen</span>}
                  <AnimatePresence>
                    {on && (
                      <motion.span
                        key="on"
                        initial={{ scale: 0.6, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        exit={{ scale: 0.6, opacity: 0 }}
                        transition={spring.snappy}
                        className="absolute top-1.5 right-1.5 flex size-5 items-center justify-center rounded-full bg-volt text-on-volt"
                      >
                        <Check className="size-3.5" />
                      </motion.span>
                    )}
                  </AnimatePresence>
                </span>
                <span className="flex min-w-0 items-center gap-2 px-1 pb-0.5">
                  {s.kind === "screen" ? <Monitor className="size-4 shrink-0 text-muted" /> : <AppWindow className="size-4 shrink-0 text-muted" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">{s.name}</span>
                    <span className="block truncate text-[11.5px] text-muted">{s.kind === "screen" ? `${s.width}×${s.height}` : s.app}</span>
                  </span>
                </span>
              </button>
            );
          })
        )}
      </div>

      <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1.5">
          <span className="text-[12px] text-muted">Resolution</span>
          <Select label="Resolution" value={options.maxHeight} onChange={(v) => set({ maxHeight: v })} options={RESOLUTIONS} />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-[12px] text-muted">Frame rate</span>
          <Select label="Frame rate" value={options.maxFps} onChange={(v) => set({ maxFps: v })} options={FRAME_RATES} />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-[12px] text-muted">Best for</span>
          <Select label="Best for" value={options.motion ? 1 : 0} onChange={(v) => set({ motion: v === 1 })} options={KINDS} />
        </div>
      </div>
      <p className="mt-2 text-[12px] text-faint">
        {options.motion ? "Smooth for videos and games; lowers sharpness first on a slow connection." : "Keeps text sharp; lowers the frame rate first on a slow connection."}
      </p>

      <div className="mt-5 flex items-center justify-end gap-2">
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button variant="primary" disabled={!picked} onClick={() => picked && share(picked.id)}>
          <MonitorUp className="size-4" />
          {picked ? `Share ${picked.name}` : "Share"}
        </Button>
      </div>
    </Dialog>
  );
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
