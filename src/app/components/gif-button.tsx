/**
 * The GIF button in the chat bar: search GIFs (or browse trending ones) and
 * send one as a file. Searches go through your mailbox server, so the GIF
 * service never learns who's searching. The button only shows when one of
 * your mailbox servers offers GIFs, and can be turned off in Settings.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Button, Spinner, cn, popDown, popUp } from "@selfchat/ui";
import { useNavigate } from "@tanstack/react-router";
import { create } from "zustand";
import { api, errorMessage, type GifInfo, type GifStatus } from "../core/api";
import { usePickerPanel } from "./emoji-button";
import { useAppState, useUpdateSettings } from "../core/queries";

const PICKER_W = 380;
const PICKER_H = 440;
const KEY = "selfchat.gifButton";

/** Whether the GIF button shows on this device (Settings › Files). */
export const useGifButton = create<{ on: boolean; set: (on: boolean) => void }>((set) => ({
  on: (() => {
    try {
      return localStorage.getItem(KEY) !== "off";
    } catch {
      return true;
    }
  })(),
  set: (on) => {
    try {
      localStorage.setItem(KEY, on ? "on" : "off");
    } catch {
      // Not remembered; it still applies now.
    }
    set({ on });
  },
}));

/**
 * The GIF button: `shown` unless you turned it off in Settings, and
 * `ready` once GIF search has a way to work: your mailbox server, a
 * friend's, or searching directly if you chose that. Until then it shows
 * greyed out and walks you through turning GIFs on.
 */
export function useGifsAvailable() {
  const on = useGifButton((s) => s.on);
  const q = useGifStatus(on);
  return { shown: on, ready: on && !!q.data && q.data.route !== "none", status: q.data };
}

/** How GIF search works now. Refreshed when settings change. */
export function useGifStatus(enabled = true) {
  return useQuery({ queryKey: ["gifStatus"], queryFn: () => api.gifStatus(), staleTime: 5 * 60_000, enabled });
}

/** Where searches go, in a few plain words, for the picker and Settings. */
export function gifRouteText(status: GifStatus | undefined): string {
  switch (status?.route) {
    case "own":
      return "Searched through your mailbox server.";
    case "friend":
      return `Searched through ${status.friend ?? "a friend"}'s mailbox server.`;
    case "direct":
      return "Searched directly. KLIPY sees your address.";
    default:
      return "GIFs aren't set up yet.";
  }
}

export function GifButton({
  onPick,
  ready,
  status,
}: {
  onPick: (gif: GifInfo) => Promise<void>;
  ready: boolean;
  status: GifStatus | undefined;
}) {
  const [open, setOpen] = useState(false);
  const { box, panel, pos } = usePickerPanel(open, () => setOpen(false), PICKER_W, ready ? PICKER_H : NEEDS_H);
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-label={ready ? "GIFs" : "GIFs, not set up yet"}
        aria-disabled={!ready}
        data-tooltip={ready ? "GIFs" : "Turn on GIFs"}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "flex h-8 min-w-8 items-center justify-center rounded-lg px-1 text-faint hover:bg-hover hover:text-fg",
          !ready && "opacity-45 hover:opacity-80",
          open && "bg-hover text-fg opacity-100",
        )}
      >
        {/* Sized and weighted like the icons beside it. */}
        <span className="font-mono text-[11.5px] leading-none font-semibold tracking-[0.06em]">GIF</span>
      </button>
      {createPortal(
        <AnimatePresence>
          {open && pos && (
            <motion.div
              ref={panel}
              {...(pos.up ? popUp : popDown)}
              style={{
                left: pos.left,
                top: pos.top,
                width: PICKER_W,
                height: ready ? PICKER_H : undefined,
                transformOrigin: pos.up ? "bottom right" : "top right",
              }}
              className="fixed z-50 flex flex-col overflow-hidden rounded-[14px] border border-line bg-surface shadow-pane"
              role="dialog"
              aria-label="GIFs"
            >
              {ready ? (
                <GifPicker
                  route={gifRouteText(status)}
                  onPick={async (g) => {
                    await onPick(g);
                    setOpen(false);
                  }}
                />
              ) : (
                <GifSetup onClose={() => setOpen(false)} directAvailable={!!status?.directAvailable} />
              )}
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </div>
  );
}

/** Height of the setup guide, for placing it. */
const NEEDS_H = 420;

/**
 * Turning GIFs on, for people who haven't: two plain choices, the quick
 * one and the private one, with what each means.
 */
function GifSetup({ onClose, directAvailable }: { onClose: () => void; directAvailable: boolean }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const update = useUpdateSettings();
  const settings = useAppState().data?.settings;
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-col gap-3 px-4 py-4">
      <div>
        <p className="font-medium">Turn on GIFs</p>
        <p className="mt-0.5 text-[13px] text-muted">Pick how selfchat finds GIFs. You can change it later in Settings › Files.</p>
      </div>
      {directAvailable && (
        <div className="rounded-xl border border-line bg-surface-2 px-3.5 py-3">
          <p className="text-[13.5px] font-medium">Search directly</p>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-muted">
            Works straight away. The GIF service, KLIPY, sees your internet address and what you search for. It never sees
            your name, your friends or your chats.
          </p>
          <Button
            size="sm"
            variant="primary"
            className="mt-2.5"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                if (settings) await update.mutateAsync({ ...settings, gifsDirect: true });
                await qc.invalidateQueries({ queryKey: ["gifStatus"] });
              } finally {
                setBusy(false);
              }
            }}
          >
            Turn on GIFs
          </Button>
        </div>
      )}
      <div className="rounded-xl border border-line px-3.5 py-3">
        <p className="text-[13.5px] font-medium">Through a mailbox server</p>
        <p className="mt-0.5 text-[12.5px] leading-relaxed text-muted">
          More private. If you or a friend has a mailbox server with GIFs on, searches go through it and the GIF service
          never sees you. It turns on by itself.
        </p>
        <Button
          size="sm"
          variant="ghost"
          className="mt-2 -ml-2"
          onClick={() => {
            onClose();
            void navigate({ to: "/settings", hash: "node" });
          }}
        >
          Set up a mailbox server
        </Button>
      </div>
    </div>
  );
}

function GifPicker({ onPick, route }: { onPick: (gif: GifInfo) => Promise<void>; route: string }) {
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Search once typing pauses.
  useEffect(() => {
    const t = setTimeout(() => setQuery(text.trim()), 350);
    return () => clearTimeout(t);
  }, [text]);
  const results = useInfiniteQuery({
    queryKey: ["gifs", query],
    queryFn: ({ pageParam }) => api.gifSearch(query, pageParam),
    initialPageParam: 1,
    getNextPageParam: (last) => last.next ?? undefined,
    staleTime: 5 * 60_000,
  });
  const gifs = results.data?.pages.flatMap((p) => p.gifs) ?? [];
  // Two columns, each GIF going under the shorter one.
  const cols: [GifInfo[], GifInfo[]] = [[], []];
  const heights = [0, 0];
  for (const g of gifs) {
    const c = heights[0] <= heights[1] ? 0 : 1;
    cols[c].push(g);
    heights[c] += g.width ? g.height / g.width : 1;
  }
  const more = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = more.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting && results.hasNextPage && !results.isFetchingNextPage) void results.fetchNextPage();
    });
    io.observe(el);
    return () => io.disconnect();
  }, [results]);

  const pick = async (g: GifInfo) => {
    if (sending) return;
    setSending(g.id);
    setError(null);
    try {
      await onPick(g);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSending(null);
    }
  };

  return (
    <>
      <label className="mx-2 mt-2 flex h-8 shrink-0 items-center gap-2 rounded-lg border border-line bg-surface-2 px-2.5 focus-within:border-line-strong">
        <Search className="size-3.5 shrink-0 text-faint" />
        <input
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Search GIFs"
          aria-label="Search GIFs"
          className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-faint"
        />
      </label>
      <p className="px-3 pt-2 pb-1 text-[11.5px] font-medium text-faint">{query ? `GIFs for “${query}”` : "Trending"}</p>
      <div className="relative flex-1 overflow-y-auto px-2 pb-2">
        {results.isPending ? (
          <div className="flex h-full items-center justify-center">
            <Spinner />
          </div>
        ) : results.isError ? (
          <p className="px-2 py-6 text-center text-[13px] text-muted">{errorMessage(results.error)}</p>
        ) : gifs.length === 0 ? (
          <p className="px-2 py-6 text-center text-[13px] text-faint">No GIFs found.</p>
        ) : (
          <div className="flex gap-1.5">
            {cols.map((col, i) => (
              <div key={i} className="flex min-w-0 flex-1 flex-col gap-1.5">
                {col.map((g) => (
                  <GifTile key={g.id} gif={g} busy={sending === g.id} dim={!!sending && sending !== g.id} onPick={() => void pick(g)} />
                ))}
              </div>
            ))}
          </div>
        )}
        <div ref={more} className="h-4" />
        {results.isFetchingNextPage && (
          <div className="flex justify-center py-2">
            <Spinner />
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center justify-between border-t border-line px-3 py-1.5 text-[11px] text-faint">
        <span className={cn(error && "text-danger")}>{error ?? route}</span>
        <span>Powered by KLIPY</span>
      </div>
    </>
  );
}

function GifTile({ gif, busy, dim, onPick }: { gif: GifInfo; busy: boolean; dim: boolean; onPick: () => void }) {
  const src = useQuery({ queryKey: ["gifPreview", gif.id], queryFn: () => api.gifData(gif.id, true), staleTime: Infinity, gcTime: 10 * 60_000 }).data;
  return (
    <button
      type="button"
      onClick={onPick}
      aria-label={`Send ${gif.title}`}
      data-tooltip={gif.title}
      className={cn("relative overflow-hidden rounded-lg bg-surface-2 transition-opacity hover:brightness-110", dim && "opacity-50")}
      style={{ aspectRatio: gif.width && gif.height ? `${gif.width} / ${gif.height}` : "4 / 3" }}
    >
      {src && <img src={src} alt={gif.title} className="size-full object-cover" />}
      {busy && (
        <span className="absolute inset-0 flex items-center justify-center bg-black/40">
          <Spinner />
        </span>
      )}
    </button>
  );
}
