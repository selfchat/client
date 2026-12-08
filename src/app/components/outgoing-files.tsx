/**
 * Files on their way out, the same in a chat and a community channel: the
 * ones waiting in the message box (kept with the draft, so they stay when
 * you switch away), picking, dropping and pasting them, getting them ready
 * to send, and the bars above the message box (who you're replying to,
 * the files waiting).
 */
import { useEffect, useState, type RefObject } from "react";
import { plainText } from "../lib/markdown";
import { AnimatePresence, motion } from "motion/react";
import { CornerUpLeft, FileText, Film, Paperclip, Upload, X } from "@selfchat/ui/icons";
import { collapse, fade } from "@selfchat/ui";
import { api, type GifInfo, type Message, type OutgoingFile } from "../core/api";
import { useAppState } from "../core/queries";
import { useDraft, useDrafts } from "../core/drafts";
import { formatSize } from "../lib/images";
import { fromBlobs, fromPaths, prepare, type Pending } from "../lib/outgoing";
import { gifFull } from "./gif-button";
import type { Person } from "./message";

/** At most this many files in one message. */
const MAX_FILES = 10;
/** Pasted files bigger than this aren't taken. */
const MAX_PASTE = 100 * 1024 * 1024;

/**
 * The files waiting to go with the message in `id` (a chat or channel),
 * and the ways to add them. `enabled` off ignores dropped files.
 */
export function useOutgoingFiles(id: string, composer: RefObject<HTMLTextAreaElement | null>, enabled = true) {
  const draft = useDraft(id);
  const updateDraft = useDrafts((s) => s.update);
  const files = draft.files;
  const setFiles = (f: Pending[] | ((was: Pending[]) => Pending[])) =>
    updateDraft(id, (d) => ({ files: typeof f === "function" ? f(d.files) : f }));
  const [dragging, setDragging] = useState(false);
  const [original, setOriginal] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const maxPx = useAppState().data?.settings.photoMaxPx ?? 2560;

  // Files you picked, dropped or pasted: the cursor goes to the message box,
  // so Enter sends them (the file dialog leaves focus on the paperclip).
  const add = (more: Pending[]) => {
    setFiles((f) => [...f, ...more].slice(0, MAX_FILES));
    if (more.length) requestAnimationFrame(() => composer.current?.focus());
  };

  // Files kept from before a restart: get them ready again.
  useEffect(() => {
    const { paths } = useDrafts.getState().drafts[id] ?? { paths: [] };
    if (!paths.length) return;
    updateDraft(id, { paths: [] });
    void fromPaths(paths)
      .then((more) => updateDraft(id, (d) => ({ files: [...d.files, ...more].slice(0, MAX_FILES) })))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Files dropped anywhere on the window go here.
  useEffect(() => {
    if (!enabled) return;
    return api.onFileDrop((e) => {
      if (e.type === "over") setDragging(true);
      else if (e.type === "leave") setDragging(false);
      else if (e.type === "drop") {
        setDragging(false);
        void fromPaths(e.paths).then(add);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, enabled]);

  // Back to the window with files waiting to send: the cursor goes to the
  // message box, unless you were typing somewhere else.
  const waiting = files.length > 0;
  useEffect(() => {
    if (!waiting) return;
    const back = () => {
      const at = document.activeElement;
      const typing = at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement || (at as HTMLElement | null)?.isContentEditable;
      if (!typing && !document.querySelector("[role='dialog']")) composer.current?.focus();
    };
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [waiting, composer]);

  return {
    files,
    dragging,
    original,
    setOriginal,
    preparing,
    setPreparing,
    maxPx,
    add,
    remove: (i: number) => setFiles((all) => all.filter((_, j) => j !== i)),
    pasted: (list: File[]) => add(fromBlobs(list.filter((f) => f.size <= MAX_PASTE))),
    pick: async () => {
      const paths = await api.pickFiles();
      if (paths.length) add(await fromPaths(paths));
    },
    /** Takes the waiting files out of the message box, ready to send. */
    take: async (): Promise<OutgoingFile[]> => {
      const waiting = files;
      setFiles([]);
      if (!waiting.length) return [];
      setPreparing(true);
      try {
        return await Promise.all(waiting.map((f) => prepare(f, { original, maxPx })));
      } finally {
        waiting.forEach((f) => f.blob && f.preview && URL.revokeObjectURL(f.preview));
        setPreparing(false);
      }
    },
  };
}

export type OutgoingFiles = ReturnType<typeof useOutgoingFiles>;

/** A GIF from the picker, as a file to send. */
export async function gifFile(g: GifInfo): Promise<OutgoingFile> {
  const url = await gifFull(g);
  const [head, data] = url.split(",", 2);
  const mime = /^data:([^;]+)/.exec(head)?.[1] ?? "image/gif";
  const name = `${g.title.replace(/[\/:*?"<>|]+/g, " ").trim().slice(0, 60) || "GIF"}.${mime === "image/gif" ? "gif" : "webp"}`;
  return { path: null, data, name, mime, width: g.width || null, height: g.height || null };
}

/** "Drop to send to …", over the whole pane while files are dragged over the window. */
export function DropOverlay({ shown, to, note }: { shown: boolean; to: string; note: string }) {
  return (
    <AnimatePresence>
      {shown && (
        <motion.div
          {...fade}
          className="pointer-events-none absolute inset-3 z-40 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-volt bg-ground/85 text-center"
        >
          <Upload className="size-8 text-volt-text" />
          <p className="font-display text-xl font-semibold">Drop to send to {to}</p>
          <p className="text-[13px] text-muted">{note}</p>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** The paperclip at the start of the message box. */
export function AttachButton({ onPick }: { onPick: () => void }) {
  return (
    <button
      type="button"
      aria-label="Attach files"
      data-tooltip="Attach files"
      // A click leaves the cursor in the message box, so Enter after
      // choosing files sends them instead of opening this again.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onPick}
      className="flex size-9 shrink-0 items-center justify-center rounded-lg text-faint hover:bg-hover hover:text-fg"
    >
      <Paperclip className="size-5" />
    </button>
  );
}

/** Above the message box: who you're replying to, and the files waiting to go. */
export function ComposerAbove({
  replyTo,
  people,
  onStopReplying,
  outgoing,
}: {
  replyTo: Message | null;
  people: Map<string, Person>;
  onStopReplying: () => void;
  outgoing?: OutgoingFiles;
}) {
  const files = outgoing?.files ?? [];
  return (
    <AnimatePresence initial={false}>
      {(replyTo || files.length > 0) && (
        <motion.div key="above" {...collapse} className="overflow-hidden border-b border-line">
          {replyTo && (
            <div className="flex items-center gap-2 px-3 py-1.5 text-[12.5px] text-muted">
              <CornerUpLeft className="size-3.5 shrink-0 -scale-x-100" />
              <span className="truncate">
                Replying to <span className="font-medium text-fg">{replyTo.mine ? "yourself" : (people.get(replyTo.authorId)?.name ?? "Someone")}</span>
                {replyTo.body && <span className="text-faint"> — {plainText(replyTo.body).slice(0, 80)}</span>}
              </span>
              <button
                type="button"
                aria-label="Stop replying"
                data-tooltip="Stop replying (Esc)"
                onClick={onStopReplying}
                className="ml-auto rounded-md p-0.5 text-faint hover:bg-hover hover:text-fg"
              >
                <X className="size-3.5" />
              </button>
            </div>
          )}
          {outgoing && files.length > 0 && (
            <div className="flex items-center gap-2 overflow-x-auto px-3 py-2">
              {files.map((f, i) => (
                <div key={f.key} className="group relative flex h-16 w-44 shrink-0 items-center gap-2 rounded-xl border border-line bg-surface-2 p-2">
                  {f.preview ? (
                    <img src={f.preview} alt="" className="size-12 rounded-lg object-cover" />
                  ) : f.kind === "video" ? (
                    <Film className="size-8 shrink-0 text-faint" />
                  ) : (
                    <FileText className="size-8 shrink-0 text-faint" />
                  )}
                  <div className="min-w-0 text-[12px]">
                    <div className="truncate text-fg" data-tooltip={f.label}>
                      {f.label}
                    </div>
                    <div className="text-faint">{formatSize(f.size)}</div>
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${f.label}`}
                    data-tooltip="Remove"
                    onClick={() => outgoing.remove(i)}
                    className="absolute -top-1.5 -right-1.5 hidden rounded-full border border-line bg-surface p-0.5 text-faint group-hover:block hover:text-danger"
                  >
                    <X className="size-3" />
                  </button>
                </div>
              ))}
              {files.some((f) => f.kind === "image") && (
                <label
                  className="ml-1 flex shrink-0 items-center gap-1.5 text-[12px] text-muted"
                  data-tooltip={
                    outgoing.original
                      ? "Photos are sent as they are, including location and camera details."
                      : `Photos are resized to ${outgoing.maxPx} px, and location and camera details are removed.`
                  }
                >
                  <input
                    type="checkbox"
                    checked={outgoing.original}
                    onChange={(e) => outgoing.setOriginal(e.target.checked)}
                    className="accent-[var(--color-volt)]"
                  />
                  Original quality
                </label>
              )}
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
