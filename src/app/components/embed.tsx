import { useState } from "react";
import { AnimatePresence } from "motion/react";
import { ExternalLink, Play } from "lucide-react";
import { Button } from "@selfchat/ui";
import type { EmbedInfo } from "../core/api";
import { MediaViewer } from "./attachments";
import { openLink } from "./link-check";

/**
 * A link preview under a message. The sender's device made it, so showing
 * it contacts nobody. A YouTube video plays here once you click it (only
 * then does YouTube hear from this device).
 */
export function EmbedCard({ embed: e }: { embed: EmbedInfo }) {
  const [playing, setPlaying] = useState(false);
  const [zoom, setZoom] = useState(false);
  const open = () => openLink(e.url);
  const youtube = e.video?.startsWith("youtube:") ? e.video.slice("youtube:".length) : null;
  // The sender's device wrote the site name and title, so the address the
  // link really opens is shown too.
  const host = hostOf(e.url);

  if (e.isImage && e.image) {
    return (
      <>
        {/* A picture link opens here, large, not in the web browser. */}
        <button type="button" onClick={() => setZoom(true)} className="mt-1.5 block cursor-zoom-in overflow-hidden rounded-xl" data-tooltip={e.url}>
          <img src={e.image} alt="" className="max-h-80 max-w-[min(26rem,100%)] rounded-xl object-contain" />
        </button>
        <AnimatePresence>
          {zoom && (
            <MediaViewer key="zoom" src={e.image} name={e.title || host || "Picture"} onClose={() => setZoom(false)}>
              <Button
                size="sm"
                variant="ghost"
                className="text-white"
                onClick={() => {
                  setZoom(false);
                  open();
                }}
              >
                <ExternalLink /> Open in browser
              </Button>
            </MediaViewer>
          )}
        </AnimatePresence>
      </>
    );
  }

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

/** The address a link opens, without "www.". */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
