import { useRef, useState } from "react";
import { Download, EyeOff, FileText, Loader2 } from "@selfchat/ui/icons";
import { Button } from "@selfchat/ui";
import { api, type AttachmentInfo, type Message } from "../core/api";
import { albumLayout } from "../lib/album";
import { formatSize } from "../lib/images";
import { fileMark } from "./message-files";
import { openPhotos } from "./photo-viewer";

/**
 * The files in a message: pictures and videos inline, other files as cards.
 * Two or more pictures sent together share one album. Clicking a picture
 * opens the photo viewer, where you can go through all of the message's
 * pictures.
 */
export function Attachments({ m }: { m: Message }) {
  const images = m.attachments.filter((a) => a.mime.startsWith("image/"));
  const album = images.length >= 2 ? images : [];
  const rest = album.length > 0 ? m.attachments.filter((a) => !album.includes(a)) : m.attachments;
  // Where each picture shows, for the viewer to zoom out of and back into.
  const places = useRef(new Map<string, HTMLElement>());
  const place = (id: string) => (el: HTMLElement | null) => {
    if (el) places.current.set(id, el);
    else places.current.delete(id);
  };
  const open = (id: string) => {
    const ready = images.filter((a) => a.ready);
    const index = ready.findIndex((a) => a.id === id);
    if (index < 0) return;
    openPhotos(
      ready.map((a) => ({ src: api.attachmentUrl(m.id, a.id), width: a.width, height: a.height, alt: a.name, element: places.current.get(a.id) })),
      index,
      { onSave: (i) => void api.saveAttachmentAs(m.id, ready[i]!.id, ready[i]!.name) },
    );
  };
  return (
    <div className="mt-1.5 flex flex-wrap gap-2">
      {album.length > 0 && <Album m={m} images={album} onOpen={open} place={place} />}
      {rest.map((a) => (
        <Item key={a.id} m={m} a={a} onZoom={() => open(a.id)} place={place(a.id)} />
      ))}
    </div>
  );
}

/** Pictures sent together, in one grid (`albumLayout`). */
function Album({
  m,
  images,
  onOpen,
  place,
}: {
  m: Message;
  images: AttachmentInfo[];
  onOpen: (id: string) => void;
  place: (id: string) => (el: HTMLElement | null) => void;
}) {
  // Privacy settings: pictures from this person blur until you click them.
  const [shown, setShown] = useState(m.media !== "blur");
  const layout = albumLayout(images.length);
  return (
    <div
      role="group"
      aria-label={`${images.length} pictures`}
      className="relative grid w-[min(26rem,100%)] grid-cols-6 gap-1 overflow-hidden rounded-xl"
      style={{ gridTemplateRows: `repeat(${layout.rows}, ${layout.rows === 1 ? "13rem" : "8.5rem"})` }}
    >
      {layout.tiles.map((t, i) => {
        const a = images[i]!;
        const more = i === layout.tiles.length - 1 ? layout.more : 0;
        const src = a.ready ? api.attachmentUrl(m.id, a.id) : a.thumb;
        return (
          <div key={a.id} className="relative overflow-hidden bg-surface-2" style={{ gridColumn: `span ${t.cols}`, gridRow: `span ${t.rows}` }}>
            {a.ready && shown ? (
              <button
                ref={place(a.id)}
                {...fileMark(a)}
                type="button"
                onClick={() => onOpen(a.id)}
                className="group block size-full cursor-zoom-in"
                aria-label={more ? `${a.name}, and ${more} more` : a.name}
                data-tooltip={more ? undefined : a.name}
              >
                <img src={src!} alt="" loading="lazy" decoding="async" className="size-full object-cover transition-[filter] group-hover:brightness-110" />
                {more > 0 && (
                  <span className="absolute inset-0 flex items-center justify-center bg-black/55 text-xl font-medium text-white">+{more}</span>
                )}
              </button>
            ) : (
              <>
                {src && <img src={src} alt="" className="absolute inset-0 size-full scale-110 object-cover blur-xl" />}
                {shown && !a.ready && (
                  <span className="absolute inset-0 flex items-center justify-center">
                    <span className="rounded-lg bg-black/45 px-2 py-1 text-[12.5px] text-white">
                      <State m={m} a={a} sending={a.id.startsWith("local-")} compact />
                    </span>
                  </span>
                )}
              </>
            )}
          </div>
        );
      })}
      {!shown && (
        <button type="button" onClick={() => setShown(true)} className="absolute inset-0 flex items-center justify-center">
          <span className="flex items-center gap-1.5 rounded-lg bg-black/55 px-2.5 py-1.5 text-[12.5px] text-white">
            <EyeOff className="size-3.5" /> Show {images.length} pictures
          </span>
        </button>
      )}
    </div>
  );
}

function Item({ m, a, onZoom, place }: { m: Message; a: AttachmentInfo; onZoom: () => void; place: (el: HTMLElement | null) => void }) {
  const sending = a.id.startsWith("local-");
  const url = a.ready ? api.attachmentUrl(m.id, a.id) : "";
  const kind = a.mime.split("/")[0];
  // Privacy settings: pictures from this person blur until you click them.
  const [shown, setShown] = useState(m.media !== "blur");

  if (!shown && (kind === "image" || kind === "video") && (a.ready || a.thumb)) {
    const w = Math.min(320, a.width ?? 280);
    const h = a.width && a.height ? Math.min(320, (w * a.height) / a.width) : 180;
    return (
      <button
        type="button"
        onClick={() => setShown(true)}
        className="relative flex items-center justify-center overflow-hidden rounded-xl border border-line bg-surface-2"
        style={{ width: w, height: h }}
      >
        {(a.ready && kind === "image" ? url : a.thumb) && (
          <img src={a.ready && kind === "image" ? url : a.thumb!} alt="" className="absolute inset-0 size-full scale-110 object-cover blur-2xl" />
        )}
        <span className="relative flex items-center gap-1.5 rounded-lg bg-black/55 px-2.5 py-1.5 text-[12.5px] text-white">
          <EyeOff className="size-3.5" /> {kind === "video" ? "Show video" : "Show picture"}
        </span>
      </button>
    );
  }
  // "Don't download": nothing of it shows until you choose to download it.
  if (!a.ready && !a.fetching && m.media === "dontDownload" && (kind === "image" || kind === "video")) {
    return (
      <div className="flex w-80 max-w-full items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5">
        <EyeOff className="size-6 shrink-0 text-faint" />
        <div className="min-w-0 flex-1">
          <div className="font-medium text-fg">{kind === "video" ? "A video" : "A picture"}</div>
          <div className="text-[12px] text-faint">Not downloaded, by your privacy settings</div>
        </div>
        <State m={m} a={a} sending={false} compact />
      </div>
    );
  }

  if (a.ready && kind === "image") {
    return (
      <button ref={place} {...fileMark(a)} type="button" onClick={onZoom} className="block cursor-zoom-in overflow-hidden rounded-xl" data-tooltip={a.name}>
        <img
          src={url}
          alt={a.name}
          loading="lazy"
          decoding="async"
          className="max-h-80 max-w-[min(26rem,100%)] rounded-xl bg-surface-2 object-contain"
          style={a.width && a.height ? { aspectRatio: `${a.width} / ${a.height}` } : undefined}
        />
      </button>
    );
  }
  // Videos play while they download: pieces are decrypted as they arrive.
  if (kind === "video" && (a.ready || (a.fetching && a.progress > 0.02))) {
    return (
      <video
        {...fileMark(a)}
        src={api.attachmentUrl(m.id, a.id)}
        poster={a.thumb ?? undefined}
        controls
        preload="metadata"
        className="max-h-80 max-w-[min(28rem,100%)] rounded-xl bg-black"
        style={a.width && a.height ? { aspectRatio: `${a.width} / ${a.height}` } : undefined}
      />
    );
  }
  if (a.ready && kind === "audio") {
    return <audio {...fileMark(a)} src={url} controls preload="metadata" className="w-80 max-w-full" />;
  }
  if (!a.ready && (kind === "image" || kind === "video")) {
    const w = Math.min(320, a.width ?? 280);
    const h = a.width && a.height ? Math.min(320, (w * a.height) / a.width) : 180;
    return (
      <div
        className="relative flex flex-col items-center justify-center gap-2 overflow-hidden rounded-xl border border-line bg-surface-2 text-[12.5px] text-faint"
        style={{ width: w, height: h }}
      >
        {/* The sender's small preview, blurred, until the file arrives. */}
        {a.thumb && <img src={a.thumb} alt="" className="absolute inset-0 size-full scale-110 object-cover blur-md" />}
        <span className="relative rounded-lg bg-black/45 px-2 py-1 text-white">
          <State m={m} a={a} sending={sending} />
        </span>
      </div>
    );
  }
  return (
    <div {...(sending ? {} : fileMark(a))} className="flex w-80 max-w-full items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5">
      <FileText className="size-8 shrink-0 text-faint" />
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium text-fg" data-tooltip={a.name}>
          {a.name}
        </div>
        <div className="text-[12px] text-faint">{sending ? "Sending…" : formatSize(a.size)}</div>
        {a.fetching && !a.ready && (
          <div className="mt-1 h-1 overflow-hidden rounded-full bg-surface-2">
            <div className="h-full rounded-full bg-volt transition-[width]" style={{ width: `${Math.round(a.progress * 100)}%` }} />
          </div>
        )}
      </div>
      {a.ready ? (
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Save"
          data-tooltip="Save"
          onClick={() => void api.saveAttachmentAs(m.id, a.id, a.name)}
        >
          <Download />
        </Button>
      ) : (
        !sending && <State m={m} a={a} sending={false} compact />
      )}
    </div>
  );
}

/** Downloading, waiting for the sender, or a button to download. */
function State({ m, a, sending, compact }: { m: Message; a: AttachmentInfo; sending: boolean; compact?: boolean }) {
  const [asked, setAsked] = useState(false);
  if (sending) return <Loader2 className="size-5 animate-spin" />;
  if (a.fetching || asked) {
    return (
      <span className="flex items-center gap-1.5" data-tooltip="Downloading">
        <Loader2 className="size-4 animate-spin" /> {!compact && (a.progress > 0 ? `${Math.round(a.progress * 100)}%` : "Downloading…")}
      </span>
    );
  }
  return (
    <Button
      size="sm"
      variant="ghost"
      data-tooltip={m.mine ? "This file isn't on this device yet" : `Download (${formatSize(a.size)})`}
      onClick={() => {
        setAsked(true);
        void api.downloadAttachment(a.id);
      }}
    >
      <Download /> {!compact && formatSize(a.size)}
    </Button>
  );
}
