import { useMenuPosition } from "@selfchat/ui";
/**
 * Share screen in a call, like the microphone and sound buttons: the button
 * opens selfchat's own picker (a whole screen or one app's window, with
 * thumbnails and the options), or the system's picker where selfchat can't
 * list them yet. The arrow next to it opens the options: resolution and frame
 * rate. Whether it's tuned for sharp text or smooth motion is worked out
 * from what's on the screen (lib/screen-motion.ts). Options are kept on
 * this device and apply straight away, also while you're sharing.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { AppWindow, Check, ChevronRight, ChevronUp, Cpu, Gamepad2, Monitor, MonitorUp, MonitorX, RefreshCw, Settings, Video, VideoOff } from "@selfchat/ui/icons";
import { useNavigate } from "@tanstack/react-router";
import { create } from "zustand";
import { Button, Dialog, Select, Spinner, Switch, cn, collapse, popDown, popUp, spring } from "@selfchat/ui";
import { chooseScreen, setCamera, startScreenShare, stopScreenShare, useMyVideo, useScreenShare, type ShareOptions } from "../core/video";
import { useCall } from "../core/queries";
import { shareGameAudio } from "../core/native-capture";
import { canDetectGames, useGame } from "../core/game-detection";
import { inVoiceChannel } from "../core/communities";
import type { DetectedGame } from "../lib/game-activity";
import { cameraErrorText, cameraPlatform, videoConstraints } from "../lib/camera";
import { useCameras } from "./camera";
import { useVideoSettings } from "../core/voice";
import { api, type CallInfo, type CaptureSource } from "../core/api";

const RESOLUTIONS = [
  { value: 0, label: "Native resolution" },
  { value: 2160, label: "4K (2160p)" },
  { value: 1440, label: "1440p" },
  { value: 1080, label: "Full HD (1080p)" },
  { value: 720, label: "HD (720p)" },
];
const FRAME_RATES = [120, 60, 30, 15, 5].map((f) => ({ value: f, label: `${f} frames a second` }));

const KEY = "selfchat-share-options";
const DEFAULTS: ShareOptions = { maxHeight: 1080, maxFps: 30, sound: true };

function load(): ShareOptions {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<ShareOptions> | null;
    return { maxHeight: saved?.maxHeight ?? DEFAULTS.maxHeight, maxFps: saved?.maxFps ?? DEFAULTS.maxFps, sound: saved?.sound ?? DEFAULTS.sound };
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

/**
 * Shares your screen with your options: selfchat's picker asks what to
 * share, or the system's where it must. While you're sharing, what you
 * choose takes the place of what you were sharing.
 */
// A picker can outlive the call or a moderator can move you while it is open.
async function audience() {
  const call = await api.currentCall();
  return call ? JSON.stringify([call.id, call.chatId, call.answeredAt]) : null;
}

async function sameAudience(stream: MediaStream, expected: string | null) {
  if (expected && (await audience().catch(() => null)) === expected) return true;
  stream.getTracks().forEach((t) => t.stop());
  return false;
}

export async function shareScreen(tab: CaptureSource["kind"] | null = null) {
  const expected = await audience().catch(() => null);
  if (!expected) return;
  const sources = await api.captureSources().catch(() => null);
  if (sources) {
    usePicker.setState({ open: true, expected, tab });
    return;
  }
  const options = useShareOptions.getState().options;
  try {
    const stream = await chooseScreen(options);
    if (await sameAudience(stream, expected)) await startScreenShare(stream, options);
  } catch (e) {
    shareFailed(e);
  }
}

/** Shares the game that's running, with its sound unless you turned that off. */
export async function shareGame(game: DetectedGame) {
  const call = await api.currentCall().catch(() => null);
  const expected = await audience().catch(() => null);
  if (!call || !expected) return;
  // Minimised, there's nothing to show yet: choose from what's open instead.
  if (!game.window) return shareScreen("window");
  const sound = useShareOptions.getState().options.sound && call.games ? call.chatId : undefined;
  await shareSource({ id: game.window, kind: "window", name: game.name, app: game.name, icon: game.icon }, expected, sound);
}

/** Shares the screen or window you chose. */
async function shareSource(source: Pick<CaptureSource, "id" | "kind" | "name" | "app" | "icon">, expected: string | null, soundChannel?: string) {
  const options = useShareOptions.getState().options;
  const camera = source.id.startsWith(CAMERA) ? source.id.slice(CAMERA.length) : null;
  try {
    const stream = camera
      ? await navigator.mediaDevices.getUserMedia({ video: videoConstraints(camera, options.maxHeight, options.maxFps), audio: false })
      : await api.captureSource(source.id, options.maxHeight, options.maxFps);
    if (!(await sameAudience(stream, expected))) return;
    const track = stream.getVideoTracks()[0];
    // A game is smooth motion from the start, and stays so. Anything else
    // starts with sharp text, and the sender switches to motion when a game or a video plays.
    const game = useGame.getState().running?.window === source.id;
    if (track) track.contentHint = camera || game ? "motion" : "detail";
    await startScreenShare(stream, options, source.kind === "window" ? (source.app ?? source.name) : source.name, source.icon ?? null);
    if (soundChannel && useScreenShare.getState().stream === stream) {
      try {
        await shareGameAudio(stream, soundChannel);
      } catch {
        if (useScreenShare.getState().stream === stream) {
          useMyVideo.getState().set({ error: "Couldn't share the sound. Your screen is still shared." });
        }
        return;
      }
      if (useScreenShare.getState().stream === stream) useScreenShare.setState({ withAudio: true });
    }
  } catch (e) {
    if (camera) useMyVideo.getState().set({ error: cameraErrorText(e, cameraPlatform(navigator.userAgent, navigator.maxTouchPoints > 1)) });
    else shareFailed(e);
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

/** Starts the id of a camera or capture card in the picker; the rest is its id in the window. */
const CAMERA = "camera:";

/** A capture card plays another screen, so it's shared as one. */
const isCaptureCard = (name: string) => /capture|hdmi/i.test(name);

/** Whether selfchat's own picker is open. */
const usePicker = create<{ open: boolean; expected: string | null; tab: CaptureSource["kind"] | null }>(() => ({ open: false, expected: null, tab: null }));

/** How often the thumbnails catch up while the picker is open. */
const REFRESH_MS = 2000;

const TABS = [
  { id: "window", label: "Applications", Icon: AppWindow, empty: "No app windows are open." },
  { id: "screen", label: "Entire screen", Icon: Monitor, empty: "No screens were found." },
  { id: "device", label: "Devices", Icon: Video, empty: "No cameras or capture cards are connected." },
] as const;

/** The options in a few words, for the picker's footer: "1080p · 30 fps". */
function optionsLine(o: ShareOptions): string {
  const res = o.maxHeight === 0 ? "Native resolution" : o.maxHeight === 2160 ? "4K" : `${o.maxHeight}p`;
  return `${res} · ${o.maxFps} fps`;
}

/**
 * selfchat's own picker: app windows, whole screens and video devices,
 * with live thumbnails. Clicking one shares it; the settings button at the
 * bottom opens how. Mount once; `shareScreen` opens it.
 */
export function ScreenPicker() {
  const open = usePicker((s) => s.open);
  const call = useCall().data;
  const close = () => usePicker.setState({ open: false });
  const [sources, setSources] = useState<CaptureSource[] | null>(null);
  const { cameras, refresh } = useCameras();
  const [tab, setTab] = useState<CaptureSource["kind"]>("window");
  const [settings, setSettings] = useState(false);
  const { options, set } = useShareOptions();
  const sharing = useScreenShare((s) => !!s.stream);
  const { settings: video, change: changeVideo } = useVideoSettings();
  const navigate = useNavigate();
  const goToSettings = (page: string) => {
    close();
    void navigate({ to: "/settings", hash: page });
  };

  useEffect(() => {
    if (!open) return;
    setSources(null);
    setSettings(false);
    refresh();
    let live = true;
    let first = true;
    const load = () =>
      void api
        .captureSources()
        .then((s) => {
          if (!live || !s) return;
          setSources(s);
          // Start on the first tab that has something in it.
          const wanted = usePicker.getState().tab;
          if (first) setTab(wanted && (wanted === "device" || s.some((x) => x.kind === wanted)) ? wanted : (TABS.find((t) => s.some((x) => x.kind === t.id))?.id ?? "window"));
          first = false;
        })
        .catch(() => {});
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Cameras and capture cards are the window's to list, not the app's.
  const devices = cameras.map((c): CaptureSource => ({ id: CAMERA + c.id, kind: "device", name: c.name, app: null, width: 0, height: 0, primary: false, thumbnail: null, icon: null }));
  const list = [...(sources ?? []), ...devices].filter((s) => s.kind === tab);
  const voice = !!call && inVoiceChannel(call);
  const share = (source: CaptureSource) => {
    close();
    // With friends a camera is your camera, beside any screen you share. A
    // voice channel has no cameras, and a capture card shows a screen.
    if (source.kind === "device" && !voice && !isCaptureCard(source.name)) {
      if (video) changeVideo({ camera: source.id.replace(CAMERA, ""), cameraName: source.name });
      void setCamera(true);
      return;
    }
    void shareSource(source, usePicker.getState().expected, options.sound && canDetectGames && (source.kind === "window" || source.kind === "screen") && call?.games ? call.chatId : undefined);
  };
  const current = TABS.find((t) => t.id === tab)!;

  return (
    <Dialog open={open} onClose={close} title={sharing ? "Share something else" : "Share your screen"} className="max-w-[920px]">
      <div role="tablist" aria-label="What to share" className="grid grid-cols-3 gap-1 rounded-xl bg-surface p-1">
        {TABS.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={cn(
              "relative isolate flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-[13.5px] whitespace-nowrap transition-colors",
              tab === id ? "font-medium text-fg" : "text-muted hover:text-fg",
            )}
          >
            {tab === id && <motion.span layoutId="share-picker-tab" transition={spring.snappy} className="absolute inset-0 -z-10 rounded-lg bg-surface-2 shadow-sm" />}
            <Icon className="size-4" />
            {label}
          </button>
        ))}
      </div>

      {canDetectGames && call?.games && (tab === "window" || tab === "screen") && (
        <div className="mt-3 flex items-center justify-between gap-4 rounded-xl bg-surface-2 px-3 py-2">
          <div>
            <p className="text-sm font-medium">Share sound</p>
            <p className="text-[12.5px] text-muted">
              {tab === "window"
                ? "Everyone here hears this app and its other windows, even when your microphone is off."
                : "Everyone here hears your computer's sound, apart from selfchat, even when your microphone is off."}
            </p>
          </div>
          <Switch label="Share sound" checked={!!options.sound} onCheckedChange={(on) => set({ sound: on })} />
        </div>
      )}
      <div role="list" aria-label={current.label} className="-mx-1 mt-4 grid max-h-[58vh] grid-cols-1 gap-x-4 gap-y-3 overflow-y-auto p-1 sm:grid-cols-2">
        {!sources ? (
          <div className="col-span-full flex justify-center py-20">
            <Spinner />
          </div>
        ) : list.length === 0 ? (
          <p className="col-span-full py-20 text-center text-muted">{current.empty}</p>
        ) : (
          list.map((s) => (
            <div key={s.id} role="listitem" className="min-w-0">
              <button
                type="button"
                aria-label={`Share ${s.name}`}
                onClick={() => share(s)}
                className="group flex w-full min-w-0 flex-col gap-2 rounded-xl p-1 text-left"
              >
                <span className="relative aspect-video w-full overflow-hidden rounded-lg bg-black ring-1 ring-line transition-shadow group-hover:ring-2 group-hover:ring-volt group-focus-visible:ring-2 group-focus-visible:ring-volt">
                  {s.thumbnail ? (
                    <img src={s.thumbnail} alt="" draggable={false} className="h-full w-full object-contain" />
                  ) : (
                    <span className="flex h-full items-center justify-center text-faint">
                      <Video className="size-8" />
                    </span>
                  )}
                  {s.primary && <span className="absolute top-2 left-2 rounded-md bg-black/60 px-1.5 py-0.5 text-[11px] text-white">Main screen</span>}
                  <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100">
                    <span className="flex items-center gap-1.5 rounded-lg bg-volt px-3 py-1.5 text-[13px] font-medium text-on-volt">
                      <MonitorUp className="size-4" />
                      Share
                    </span>
                  </span>
                </span>
                <span className="flex min-w-0 items-center gap-2 px-0.5">
                  {s.icon ? (
                    <img src={s.icon} alt="" className="size-4 shrink-0 rounded" />
                  ) : s.kind === "screen" ? (
                    <Monitor className="size-4 shrink-0 text-muted" />
                  ) : s.kind === "device" ? (
                    <Video className="size-4 shrink-0 text-muted" />
                  ) : (
                    <AppWindow className="size-4 shrink-0 text-muted" />
                  )}
                  <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">
                    {s.kind === "window" && s.app ? `${s.name} - ${s.app}` : s.name}
                  </span>
                  {s.kind === "screen" && <span className="shrink-0 text-[12px] text-faint">{`${s.width}×${s.height}`}</span>}
                </span>
              </button>
            </div>
          ))
        )}
      </div>

      <AnimatePresence initial={false}>
        {settings && (
          <motion.div key="settings" {...collapse} className="overflow-hidden">
            <div className="mt-4 grid grid-cols-1 gap-3 rounded-xl border border-line bg-surface p-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <span className="text-[12px] text-muted">Resolution</span>
                <Select label="Resolution" value={options.maxHeight} onChange={(v) => set({ maxHeight: v })} options={RESOLUTIONS} />
              </div>
              <div className="flex flex-col gap-1.5">
                <span className="text-[12px] text-muted">Frame rate</span>
                <Select label="Frame rate" value={options.maxFps} onChange={(v) => set({ maxFps: v })} options={FRAME_RATES} />
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="mt-4 flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13.5px] font-medium">Tuned to what you share</p>
          <p className="truncate text-[12px] text-muted">{optionsLine(options)}</p>
        </div>
        {/* A quick way to the setting that matters here. */}
        <Button
          variant="ghost"
          size="sm"
          className="text-muted"
          data-tooltip="Settings › Voice and video › Video encoding"
          onClick={() => goToSettings("voice")}
        >
          <Cpu className="size-4" />
          {video ? `Hardware acceleration: ${video.hardwareAcceleration ? "on" : "off"}` : "Hardware acceleration"}
        </Button>
        <Button
          variant="secondary"
          size="icon"
          aria-label={settings ? "Hide sharing settings" : "Sharing settings"}
          aria-expanded={settings}
          data-tooltip={settings ? "Hide sharing settings" : "Sharing settings"}
          className={cn(settings && "bg-volt-soft text-volt-text")}
          onClick={() => setSettings((v) => !v)}
        >
          <Settings />
        </Button>
      </div>
    </Dialog>
  );
}

/** Whether this window can share a screen at all. */
export const CAN_SHARE_SCREEN = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getDisplayMedia;

/** "1080p · 30 fps": how you share your screen now. */
export function useShareLine(): string {
  return optionsLine(useShareOptions((s) => s.options));
}

/** A voice channel on a community server from before it could pass on screens. */
const TOO_OLD = "This community server needs version 0.5 or later to share screens";

/**
 * Share screen (or Stop sharing), with what to share and its options behind
 * the arrow. `fill` spreads it over its place in the corner's row.
 */
export function ShareControl({ call, big = false, above = false, fill = false }: { call: CallInfo; big?: boolean; above?: boolean; fill?: boolean }) {
  const sharing = !!call.screen;
  const size = big ? "icon" : "icon-sm";
  if (inVoiceChannel(call) && !call.games) {
    return (
      <span data-tooltip={TOO_OLD} className={cn("flex", fill && "flex-1 rounded-[10px] bg-surface-2")}>
        <Button variant={big ? "secondary" : "ghost"} size={size} disabled aria-label={TOO_OLD} className={cn(fill && "w-full")}>
          <MonitorUp />
        </Button>
      </span>
    );
  }
  return (
    <span className={cn("flex", fill && "flex-1 rounded-[10px] bg-surface-2", fill && sharing && "bg-volt-soft")}>
      <Button
        variant={big ? "secondary" : "ghost"}
        size={size}
        aria-pressed={sharing}
        aria-label={sharing ? "Stop sharing" : "Share screen"}
        data-tooltip={sharing ? "Stop sharing" : "Share screen"}
        disabled={call.state !== "active"}
        className={cn("rounded-r-none", fill && "w-auto min-w-0 flex-1 px-0", sharing && "bg-volt-soft text-volt-text")}
        onClick={() => void (sharing ? stopScreenShare() : shareScreen())}
      >
        {sharing ? <MonitorX /> : <MonitorUp />}
      </Button>
      <ShareMenu call={call} big={big} above={above} />
    </span>
  );
}

/** Where selfchat has its own picker, with apps and screens apart. Elsewhere the system's picker asks. */
const CAN_PICK = canDetectGames;

function ShareItem({ icon, label, run, close }: { icon: ReactNode; label: string; run: () => void; close: () => void }) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={() => {
        close();
        run();
      }}
      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-hover [&_svg]:size-4 [&_svg]:text-muted"
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  );
}

type Section = "resolution" | "fps" | null;

function ShareMenu({ call, big, above }: { call: CallInfo; big: boolean; above: boolean }) {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<Section>(null);
  const ref = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const placeMenu = useMenuPosition(above ? "above" : "below", ref, menuRef);
  const { options, set } = useShareOptions();
  const sharing = !!call.screen;
  const what = useScreenShare((s) => s.what);
  const running = useGame((s) => s.running);
  const voice = inVoiceChannel(call);
  // The running game, unless it's what you're sharing already.
  const game = running?.window && !(sharing && what === running.name) ? running : null;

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
    setSection(null);
    setOpen((o) => !o);
  };

  // What the sender worked out it's showing, while you share.
  const motionNow = useMyVideo((s) => s.sending.screen?.motion);
  const rows: { id: Exclude<Section, null>; title: string; value: number; choices: { value: number; label: string }[]; pick: (v: number) => void }[] = [
    { id: "resolution", title: "Resolution", value: options.maxHeight, choices: RESOLUTIONS, pick: (v) => set({ maxHeight: v }) },
    { id: "fps", title: "Frame rate", value: options.maxFps, choices: FRAME_RATES, pick: (v) => set({ maxFps: v }) },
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
          {open && (
            <motion.div
              {...(above ? popUp : popDown)}
              ref={placeMenu}
              role="menu"
              aria-label="Screen sharing options"
              style={{ position: "fixed", width: WIDTH, transformOrigin: above ? "bottom center" : "top center" }}
              className="z-50 max-h-[calc(100vh-5rem)] overflow-y-auto rounded-xl border border-line bg-canvas p-1.5 shadow-pane"
            >
              {sharing && <ShareItem icon={<MonitorX />} label="Stop sharing" run={() => void stopScreenShare()} close={() => setOpen(false)} />}
              {game && (
                <ShareItem
                  icon={game.icon ? <img src={game.icon} alt="" className="size-4 rounded" /> : <Gamepad2 />}
                  label={`Share ${game.name}`}
                  run={() => void shareGame(game)}
                  close={() => setOpen(false)}
                />
              )}
              {CAN_PICK ? (
                <>
                  <ShareItem icon={<AppWindow />} label={sharing ? "Share another app…" : "Share an app…"} run={() => void shareScreen("window")} close={() => setOpen(false)} />
                  <ShareItem icon={<Monitor />} label="Share an entire screen…" run={() => void shareScreen("screen")} close={() => setOpen(false)} />
                  {!call.camera && <ShareItem icon={<Video />} label="Share your camera…" run={() => void shareScreen("device")} close={() => setOpen(false)} />}
                </>
              ) : (
                <ShareItem icon={sharing ? <RefreshCw /> : <MonitorUp />} label={sharing ? "Share something else…" : "Share screen…"} run={() => void shareScreen()} close={() => setOpen(false)} />
              )}
              {!voice && call.camera && <ShareItem icon={<VideoOff />} label="Turn off camera" run={() => void setCamera(false)} close={() => setOpen(false)} />}
              {!voice && !call.camera && !CAN_PICK && <ShareItem icon={<Video />} label="Turn on camera" run={() => void setCamera(true)} close={() => setOpen(false)} />}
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
              {voice && canDetectGames && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={!!options.sound}
                  onClick={() => set({ sound: !options.sound })}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-hover"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-medium">Share sound</span>
                    <span className="block text-[11.5px] text-muted">{sharing ? "From the next thing you share." : "Everyone hears what you share."}</span>
                  </span>
                  {options.sound && <Check className="size-4 shrink-0 text-volt-text" />}
                </button>
              )}
              <p className="px-2.5 pt-1.5 pb-1 text-[11.5px] text-faint">
                {motionNow === undefined
                  ? "Smooth for games and videos, sharp for text: picked from what you share."
                  : motionNow
                    ? "Now smooth: a game or a video is playing."
                    : "Now sharp: for text and still things."}{" "}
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
