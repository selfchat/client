import { useRef, useState } from "react";
import { Play } from "@selfchat/ui/icons";
import type { EmbedInfo } from "../core/api";
import { dateTime, longDate } from "../lib/format";
import { xPost } from "../lib/x-post";
import { openLink } from "./link-check";
import { openPhotos } from "./photo-viewer";

/**
 * A link preview under a message. The sender's device made it, so showing
 * it contacts nobody. A YouTube video plays here once you click it (only
 * then does YouTube hear from this device).
 */
export function EmbedCard({ embed: e }: { embed: EmbedInfo }) {
  const [playing, setPlaying] = useState(false);
  const picture = useRef<HTMLImageElement>(null);
  const open = () => openLink(e.url);
  const youtube = e.video?.startsWith("youtube:") ? e.video.slice("youtube:".length) : null;
  // The sender's device wrote the site name and title, so the address the
  // link really opens is shown too.
  const host = hostOf(e.url);

  if (e.isImage && e.image) {
    return (
      <>
        {/* A picture link opens here, large, not in the web browser. */}
        <button
          type="button"
          onClick={() => openPhotos([{ src: e.image!, alt: e.title || host || "Picture", element: picture.current }], 0, { onOpenLink: open })}
          className="mt-1.5 block cursor-zoom-in overflow-hidden rounded-xl"
          data-tooltip={e.url}
        >
          <img ref={picture} src={e.image} alt="" className="max-h-80 max-w-[min(26rem,100%)] rounded-xl object-contain" />
        </button>
      </>
    );
  }

  const post = xPost(e.url);
  if (post && (e.description || e.image)) return <PostCard embed={e} host={host} postedAt={post.postedAt} onOpen={open} />;

  return (
    <div className="mt-1.5 max-w-[min(30rem,100%)] rounded-xl border border-line border-l-4 border-l-volt bg-surface p-3">
      {(e.site || host) && (
        <div className="text-[12px] text-faint">
          {e.site && e.site.toLowerCase() !== host ? `${e.site} · ${host}` : host || e.site}
        </div>
      )}
      {e.title && (
        <button
          type="button"
          onClick={open}
          className="mt-0.5 block text-left font-medium text-volt-text hover:underline"
          data-tooltip={e.url}
        >
          {e.title}
        </button>
      )}
      {e.description && <p className="mt-1 line-clamp-3 text-[13px] text-muted">{e.description}</p>}
      {youtube ? (
        <div className="relative mt-2.5 aspect-video w-full overflow-hidden rounded-lg bg-black">
          {playing ? (
            <iframe
              src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(youtube)}?autoplay=1`}
              title={e.title ?? "YouTube video"}
              allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
              className="absolute inset-0 size-full"
            />
          ) : (
            <button
              type="button"
              onClick={() => setPlaying(true)}
              aria-label="Play video"
              data-tooltip="Play here"
              className="group absolute inset-0 flex items-center justify-center"
            >
              {e.image && <img src={e.image} alt="" className="absolute inset-0 size-full object-cover" />}
              <span className="relative flex size-14 items-center justify-center rounded-full bg-black/70 text-white transition-transform group-hover:scale-110">
                <Play className="size-6 translate-x-0.5 fill-current" />
              </span>
            </button>
          )}
        </div>
      ) : (
        e.image && (
          <button type="button" onClick={open} className="mt-2.5 block w-full overflow-hidden rounded-lg">
            <img src={e.image} alt="" className="max-h-64 w-full object-cover" />
          </button>
        )
      )}
    </div>
  );
}

/**
 * A post: who wrote it, all its words on their own lines, its whole
 * picture, then where and when it was posted.
 */
function PostCard({ embed: e, host, postedAt, onOpen }: { embed: EmbedInfo; host: string; postedAt: number | null; onOpen: () => void }) {
  return (
    <div className="mt-1.5 w-fit max-w-[min(27rem,100%)] rounded-xl border border-line border-l-4 border-l-volt bg-surface p-3">
      {e.title && (
        <button
          type="button"
          onClick={onOpen}
          className="block max-w-full text-left font-medium break-words text-volt-text hover:underline"
          data-tooltip={e.url}
        >
          {e.title}
        </button>
      )}
      {e.description && <p className="mt-1 text-[13px] break-words whitespace-pre-line text-fg/90">{e.description}</p>}
      {e.image && (
        <button type="button" onClick={onOpen} aria-label="Open the post" className="mt-2.5 block max-w-full overflow-hidden rounded-lg">
          <img src={e.image} alt="" className="max-h-80 max-w-full" />
        </button>
      )}
      <div className="mt-2 text-[12px] text-faint">
        {host}
        {postedAt !== null && ` · ${postTime(postedAt)}`}
      </div>
    </div>
  );
}

/** "Today 14:05" or "12 Nov 18:00", or the whole date for another year. */
function postTime(ms: number): string {
  return new Date(ms).getFullYear() === new Date().getFullYear() ? dateTime(ms) : longDate(ms);
}

/** The address a link opens, without "www.". */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
