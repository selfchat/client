import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Download, EyeOff, FileText, Loader2, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Button, cn, fade, pop } from "@selfchat/ui";
import { api, type AttachmentInfo, type Message } from "../core/api";
import { formatSize } from "../lib/images";

/** The files in a message: pictures and videos inline, other files as cards. */
export function Attachments({ m }: { m: Message }) {
  const [zoom, setZoom] = useState<AttachmentInfo | null>(null);
  return (
    <div className="mt-1.5 flex flex-wrap gap-2">
      {m.attachments.map((a) => (
        <Item key={a.id} m={m} a={a} onZoom={() => setZoom(a)} />
      ))}
      <AnimatePresence>{zoom && <Lightbox key={zoom.id} m={m} a={zoom} onClose={() => setZoom(null)} />}</AnimatePresence>
    </div>
  );
}

function Item({ m, a, onZoom }: { m: Message; a: AttachmentInfo; onZoom: () => void }) {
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
      <button type="button" onClick={onZoom} className="block cursor-zoom-in overflow-hidden rounded-xl" data-tooltip={a.name}>
        <img
          src={url}
          alt={a.name}
          loading="lazy"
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
    return <audio src={url} controls preload="metadata" className="w-80 max-w-full" />;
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
    <div className="flex w-80 max-w-full items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5">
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

function Lightbox({ m, a, onClose }: { m: Message; a: AttachmentInfo; onClose: () => void }) {
  return (
    <MediaViewer src={api.attachmentUrl(m.id, a.id)} name={a.name} onClose={onClose}>
      <Button size="sm" variant="ghost" className="text-white" onClick={() => void api.saveAttachmentAs(m.id, a.id, a.name)}>
        <Download /> Save
      </Button>
    </MediaViewer>
  );
}

/** A picture opened large over the app, with its actions underneath. Esc or a click outside closes it. */
export function MediaViewer({ src, name, onClose, children }: { src: string; name: string; onClose: () => void; children?: ReactNode }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return createPortal(
    <motion.div
      {...fade}
      role="dialog"
      aria-label={name}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-black/85 p-8"
      onClick={onClose}
    >
      <motion.img
        {...pop}
        src={src}
        alt={name}
        className="max-h-[85vh] max-w-[90vw] rounded-lg object-contain"
        onClick={(e) => e.stopPropagation()}
      />
      <div className={cn("flex items-center gap-2 text-[13px] text-white/80")} onClick={(e) => e.stopPropagation()}>
        <span className="max-w-96 truncate">{name}</span>
        {children}
        <Button size="icon-sm" variant="ghost" className="text-white" aria-label="Close" data-tooltip="Close (Esc)" onClick={onClose}>
          <X />
        </Button>
      </div>
    </motion.div>,
    document.body,
  );
}
