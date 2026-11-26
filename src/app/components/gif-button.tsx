/**
 * The GIF button in the chat bar: search GIFs (or browse trending ones) and
 * send one as a file. Searches go the way you chose in Settings › Files:
 * through a mailbox server or a GIF relay (so the GIF service never learns
 * who's searching), directly with your own key, or a server first and then
 * directly. The button can be turned off in Settings.
 */
import { Fragment, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, Star } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Spinner, cn, popDown, popUp } from "@selfchat/ui";
import { useNavigate } from "@tanstack/react-router";
import { create } from "zustand";
import { api, errorMessage, type GifInfo, type GifSearch, type GifStatus } from "../core/api";
import { usePickerPanel } from "./emoji-button";
import { useAppState, useUpdateSettings } from "../core/queries";

const PICKER_W = 380;
/** Favourites show in the picker under ids with this in front, so sending one reads it from this device. */
const FAV = "fav:";
/** The picker's categories: searches people make most, one click away. */
export const GIF_CATEGORIES = ["Happy", "Sad", "Love", "Laugh", "Thank you", "Yes", "No", "Wow", "Hello", "Bye", "Dance", "Facepalm", "Cat", "Dog"];

/** A GIF from the picker, whole, as a data URL: a favourite from this device, or one from the searches. */
export function gifFull(g: GifInfo): Promise<string> {
  return g.id.startsWith(FAV) ? api.gifFavoriteData(g.id.slice(FAV.length)) : api.gifData(g.id, false);
}

/** Where a picker tile loads its picture from: the webview fetches and caches it, so the page holds no copy. */
function gifPreview(g: GifInfo): string {
  return g.id.startsWith(FAV) ? api.gifUrl("fav", g.id.slice(FAV.length)) : api.gifUrl("preview", g.id);
}

/** Your favourite GIFs, and starring one. */
function useFavorites() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["gifFavorites"], queryFn: () => api.gifFavorites(), staleTime: Infinity }).data ?? [];
  const ids = new Set(list.map((g) => g.id));
  const toggle = async (g: GifInfo) => {
    const id = g.id.startsWith(FAV) ? g.id.slice(FAV.length) : g.id;
    if (ids.has(id)) await api.removeGifFavorite(id);
    else await api.addGifFavorite({ ...g, id }, await gifFull(g));
    await qc.invalidateQueries({ queryKey: ["gifFavorites"] });
  };
  return { list, starred: (g: GifInfo) => ids.has(g.id.startsWith(FAV) ? g.id.slice(FAV.length) : g.id), toggle };
}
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
 * friend's, a GIF relay, or searching directly if you chose that. Until then it shows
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
    case "relay":
      return "Searched through selfchat's GIF relay.";
    case "ownRelay":
      return "Searched through your GIF relay.";
    case "direct":
      return "Searched directly. The GIF service sees your address.";
    default:
      return "GIFs aren't set up yet.";
  }
}

/** What searching directly means, shown next to the choices that can do it. */
export const GIF_HEADS_UP =
  "Searching directly, the GIF service sees your internet address and what you search for, never your name, friends or chats.";

/** A GIF relay's answer when you've searched too much this hour ("…try again in 12 minutes"). Not an error: it says when. */
export function isTooManyGifSearches(message: string): boolean {
  return message.startsWith("Too many GIF searches");
}

/** What a GIF relay is, for Settings › Files and the picker's setup step. */
export const GIF_RELAY_DETAIL =
  "Searches GIFs when no mailbox server can. It sees what you search, never your name, friends or chats, and the GIF service never sees you.";

/** The three ways to search GIFs, for Settings › Files and the picker's setup step. */
export const GIF_SEARCH_CHOICES: { value: GifSearch; label: string; detail: string; direct: boolean }[] = [
  {
    value: "mailbox",
    label: "Through a server",
    detail: "Your mailbox server, a friend's that shares GIF search, or a GIF relay. The GIF service never sees your address.",
    direct: false,
  },
  {
    value: "mailboxFirst",
    label: "Through a server first, then directly",
    detail: "Private when a mailbox server or GIF relay can search for you, direct when none can.",
    direct: true,
  },
  {
    value: "direct",
    label: "Directly from this device",
    detail: "Fastest, and works without any mailbox server.",
    direct: true,
  },
];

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
          "flex h-9 min-w-9 items-center justify-center rounded-lg px-1 text-faint hover:bg-hover hover:text-fg",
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
                // The setup step is shorter than the room kept for it: above
                // the button, it sits on the button, not at the room's top.
                ...(!ready && pos.up ? { bottom: pos.bottom } : { top: pos.top }),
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
                <GifSetup onClose={() => setOpen(false)} status={status} />
              )}
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </div>
  );
}

/** Most height the setup step takes, for placing it; it scrolls past that. */
const NEEDS_H = 460;

/**
 * Turning GIFs on, for people who haven't: selfchat's GIF relay, your own,
 * a mailbox server, or your own key, as in Settings › Files. Picking one
 * saves it, or goes on to setting it up.
 */
function GifSetup({ onClose, status }: { onClose: () => void; status: GifStatus | undefined }) {
  const directAvailable = !!status?.directAvailable;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const update = useUpdateSettings();
  const settings = useAppState().data?.settings;
  const [busy, setBusy] = useState(false);
  const toSettings = () => {
    onClose();
    void navigate({ to: "/settings", hash: "media" });
  };
  const useSelfchatRelay = async () => {
    setBusy(true);
    try {
      // Through a server, so the GIF relay is asked; directly stays a fallback if you'd chosen it.
      if (settings) {
        const gifsSearch = settings.gifsSearch === "direct" ? "mailboxFirst" : settings.gifsSearch;
        await update.mutateAsync({ ...settings, gifRelay: "selfchat", gifsSearch });
      }
      await qc.invalidateQueries({ queryKey: ["gifStatus"] });
    } finally {
      setBusy(false);
    }
  };
  const choose = async (value: GifSearch) => {
    setBusy(true);
    try {
      if (settings) await update.mutateAsync({ ...settings, gifsSearch: value });
      await qc.invalidateQueries({ queryKey: ["gifStatus"] });
      if (value === "mailbox") {
        onClose();
        void navigate({ to: "/settings", hash: "node" });
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2 overflow-y-auto px-4 py-4" style={{ maxHeight: NEEDS_H }}>
      <div className="mb-1">
        <p className="font-medium">Turn on GIFs</p>
        <p className="mt-0.5 text-[13px] text-muted">Pick how selfchat finds GIFs. You can change it later in Settings › Files.</p>
      </div>
      {status?.selfchatRelay && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void useSelfchatRelay()}
          className="rounded-xl border border-line px-3.5 py-2.5 text-left hover:border-line-strong hover:bg-hover disabled:opacity-50"
        >
          <span className="block text-[13.5px] font-medium">selfchat's GIF relay</span>
          <span className="mt-0.5 block text-[12.5px] leading-relaxed text-muted">{GIF_RELAY_DETAIL}</span>
        </button>
      )}
      <button
        type="button"
        onClick={toSettings}
        className="rounded-xl border border-line px-3.5 py-2.5 text-left hover:border-line-strong hover:bg-hover"
      >
        <span className="block text-[13.5px] font-medium">Your own GIF relay</span>
        <span className="mt-0.5 block text-[12.5px] leading-relaxed text-muted">One you run yourself, by its address.</span>
        <span className="mt-1 block text-[12.5px] font-medium text-volt-text">Add its address</span>
      </button>
      {GIF_SEARCH_CHOICES.filter((c) => directAvailable || !c.direct).map((c) => (
        <Fragment key={c.value}>
          {/* The heads-up sits right above the choices it's about. */}
          {c.value === "mailboxFirst" && (
            <p className="mt-1 rounded-lg bg-surface-2 px-3 py-2 text-[12.5px] leading-relaxed text-muted">{GIF_HEADS_UP}</p>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void choose(c.value)}
            className="rounded-xl border border-line px-3.5 py-2.5 text-left hover:border-line-strong hover:bg-hover disabled:opacity-50"
          >
            <span className="block text-[13.5px] font-medium">{c.label}</span>
            <span className="mt-0.5 block text-[12.5px] leading-relaxed text-muted">{c.detail}</span>
            {c.value === "mailbox" && (
              <span className="mt-1 block text-[12.5px] font-medium text-volt-text">Set up a mailbox server</span>
            )}
          </button>
        </Fragment>
      ))}
      {!directAvailable && (
        // No mailbox server needed: a free key on this device works too.
        <button
          type="button"
          onClick={toSettings}
          className="rounded-xl border border-line px-3.5 py-2.5 text-left hover:border-line-strong hover:bg-hover"
        >
          <span className="block text-[13.5px] font-medium">Your own GIF key</span>
          <span className="mt-0.5 block text-[12.5px] leading-relaxed text-muted">
            Add a free KLIPY or GIPHY key on this device. GIFs are searched through its built-in mailbox, or straight from here.
          </span>
          <span className="mt-1 block text-[12.5px] font-medium text-volt-text">Add a key</span>
        </button>
      )}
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
  // A category chip or "Favourites" picked, until you type.
  const [view, setView] = useState<"favorites" | string | null>(null);
  const favorites = useFavorites();
  const showingFavorites = view === "favorites" && !text.trim();
  const searchFor = text.trim() ? query : view && view !== "favorites" ? view : "";
  const results = useInfiniteQuery({
    // A GIF can only be fetched the way it was found, so each route has its own results.
    queryKey: ["gifs", route, searchFor],
    queryFn: ({ pageParam }) => api.gifSearch(searchFor, pageParam),
    initialPageParam: 1,
    getNextPageParam: (last) => last.next ?? undefined,
    getPreviousPageParam: (_first, _all, firstParam) => (firstParam > 1 ? firstParam - 1 : undefined),
    staleTime: 5 * 60_000,
    // At most this many pages kept: scrolling far doesn't grow memory.
    maxPages: 6,
    // Over a GIF relay's hourly limit, asking again won't help.
    retry: (n, e) => n < 1 && !isTooManyGifSearches(errorMessage(e)),
    enabled: !showingFavorites,
  });
  const gifs = showingFavorites
    ? favorites.list.map((g) => ({ ...g, id: FAV + g.id }))
    : (results.data?.pages.flatMap((p) => p.gifs) ?? []);
  // Two columns, each GIF going under the shorter one.
  const cols: [GifInfo[], GifInfo[]] = [[], []];
  const heights = [0, 0];
  for (const g of gifs) {
    const c = heights[0] <= heights[1] ? 0 : 1;
    cols[c].push(g);
    heights[c] += g.width ? g.height / g.width : 1;
  }
  // The next page when the end of the list scrolls into view. One
  // observer for the picker's life, reading the latest state: one made on
  // every render fired straight away each time, fetching page after page.
  const more = useRef<HTMLDivElement>(null);
  const next = useRef(results);
  next.current = results;
  useEffect(() => {
    const el = more.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => {
      const r = next.current;
      if (e.isIntersecting && r.hasNextPage && !r.isFetchingNextPage && !r.isError) void r.fetchNextPage();
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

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
      <div role="tablist" aria-label="GIF categories" className="flex shrink-0 gap-1 overflow-x-auto px-2 pt-2 pb-1 [scrollbar-width:none]">
        {[
          { id: "favorites", label: "Favourites" },
          { id: null, label: "Trending" },
          ...GIF_CATEGORIES.map((c) => ({ id: c, label: c })),
        ].map((c) => {
          const on = !text.trim() && view === c.id;
          return (
            <button
              key={c.label}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => {
                setText("");
                setQuery("");
                setView(c.id);
              }}
              className={cn(
                "flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[12px]",
                on ? "border-transparent bg-volt text-on-volt" : "border-line text-muted hover:bg-hover hover:text-fg",
              )}
            >
              {c.id === "favorites" && <Star className={cn("size-3", on && "fill-current")} />}
              {c.label}
            </button>
          );
        })}
      </div>
      <p className="px-3 pt-1 pb-1 text-[11.5px] font-medium text-faint">
        {showingFavorites ? "Your favourites" : searchFor ? (text.trim() ? `GIFs for “${searchFor}”` : searchFor) : "Trending"}
      </p>
      <div className="relative flex-1 overflow-y-auto px-2 pb-2">
        {showingFavorites && gifs.length === 0 ? (
          <p className="px-2 py-6 text-center text-[13px] text-faint">No favourites yet. Star a GIF to keep it here.</p>
        ) : !showingFavorites && results.isError && gifs.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-[13px] text-muted">
            <p>{errorMessage(results.error)}</p>
            {/* Over the limit, the message says when; your favourites still work. */}
            {isTooManyGifSearches(errorMessage(results.error)) ? (
              <button type="button" onClick={() => setView("favorites")} className="rounded-lg px-2 py-1 font-medium text-volt-text hover:bg-hover">
                Show favourites
              </button>
            ) : (
              <button type="button" onClick={() => void results.refetch()} className="rounded-lg px-2 py-1 font-medium text-volt-text hover:bg-hover">
                Try again
              </button>
            )}
          </div>
        ) : !showingFavorites && results.isPending ? (
          <div className="flex h-full items-center justify-center">
            <Spinner />
          </div>
        ) : gifs.length === 0 ? (
          <p className="px-2 py-6 text-center text-[13px] text-faint">No GIFs found.</p>
        ) : (
          <div className="flex gap-1.5">
            {cols.map((col, i) => (
              <div key={i} className="flex min-w-0 flex-1 flex-col gap-1.5">
                {col.map((g) => (
                  <GifTile
                    key={g.id}
                    gif={g}
                    busy={sending === g.id}
                    dim={!!sending && sending !== g.id}
                    onPick={() => void pick(g)}
                    starred={favorites.starred(g)}
                    onStar={() => void favorites.toggle(g).catch((e) => setError(errorMessage(e)))}
                  />
                ))}
              </div>
            ))}
          </div>
        )}
        <div ref={more} className="h-4" />
        {!showingFavorites && results.isFetchingNextPage && (
          <div className="flex justify-center py-2">
            <Spinner />
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center justify-between border-t border-line px-3 py-1.5 text-[11px] text-faint">
        <span className={cn(error && !isTooManyGifSearches(error) && "text-danger")}>{error ?? route}</span>
        <span>{poweredBy(gifs)}</span>
      </div>
    </>
  );
}

/** Who the GIFs came from: GIPHY, KLIPY or both. */
function poweredBy(gifs: GifInfo[]): string {
  const id = (g: GifInfo) => (g.id.startsWith(FAV) ? g.id.slice(FAV.length) : g.id);
  const giphy = gifs.some((g) => id(g).startsWith("giphy-"));
  const klipy = gifs.some((g) => id(g).startsWith("klipy-"));
  return giphy && klipy ? "Powered by KLIPY and GIPHY" : giphy ? "Powered by GIPHY" : "Powered by KLIPY";
}

function GifTile({
  gif,
  busy,
  dim,
  onPick,
  starred,
  onStar,
}: {
  gif: GifInfo;
  busy: boolean;
  dim: boolean;
  onPick: () => void;
  starred: boolean;
  onStar: () => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const src = gifPreview(gif);
  return (
    <div className={cn("group relative", dim && "opacity-50")}>
      <button
        type="button"
        onClick={onPick}
        aria-label={`Send ${gif.title}`}
        data-tooltip={gif.title}
        className="relative block w-full overflow-hidden rounded-lg bg-surface-2 hover:brightness-110"
        style={{ aspectRatio: gif.width && gif.height ? `${gif.width} / ${gif.height}` : "4 / 3" }}
      >
        <img
          src={src}
          alt={gif.title}
          loading="lazy"
          decoding="async"
          onLoad={() => setLoaded(true)}
          className={cn("size-full object-cover transition-opacity", loaded ? "opacity-100" : "opacity-0")}
        />
        {busy && (
          <span className="absolute inset-0 flex items-center justify-center bg-black/40">
            <Spinner />
          </span>
        )}
      </button>
      <button
        type="button"
        onClick={onStar}
        aria-pressed={starred}
        aria-label={starred ? `Remove ${gif.title} from favourites` : `Add ${gif.title} to favourites`}
        data-tooltip={starred ? "Remove from favourites" : "Add to favourites"}
        className={cn(
          "absolute top-1 right-1 rounded-md bg-black/55 p-1 text-white focus-visible:opacity-100",
          starred ? "opacity-100" : "opacity-0 group-hover:opacity-100",
        )}
      >
        <Star className={cn("size-3.5", starred && "fill-current text-volt")} />
      </button>
    </div>
  );
}
