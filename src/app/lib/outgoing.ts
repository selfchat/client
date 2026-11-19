/**
 * Files waiting above the chat bar, and getting them ready to send:
 * photos are shrunk to your Photo size (which also strips location and
 * other metadata) unless you choose original quality, and pictures and
 * videos get a small preview friends see straight away.
 */
import { api, type OutgoingFile } from "../core/api";
import { shrinkImage } from "./images";

export type PendingKind = "image" | "gif" | "video" | "file";

export interface Pending {
  key: string;
  label: string;
  size: number;
  kind: PendingKind;
  /** Something to show in the tray (pictures). */
  preview?: string;
  /** A file on this device (picked or dropped)... */
  path?: string;
  token?: string;
  /** ...or bytes (pasted). */
  blob?: Blob;
}

/** Largest preview the core accepts (selfchat-proto MAX_THUMB_BYTES). */
const THUMB_BYTES = 22 * 1024;

export function kindOf(name: string, mime?: string): PendingKind {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (ext === "gif" || mime === "image/gif") return "gif";
  if (["png", "jpg", "jpeg", "webp", "avif", "bmp"].includes(ext) || mime?.startsWith("image/")) return "image";
  if (["mp4", "m4v", "webm", "mov"].includes(ext) || mime?.startsWith("video/")) return "video";
  return "file";
}

/** Picked or dropped files, registered so they can be previewed. */
export async function fromPaths(paths: string[]): Promise<Pending[]> {
  const staged = await api.stageFiles(paths);
  return staged.map((f) => {
    const kind = kindOf(f.name);
    return {
      key: f.token,
      label: f.name,
      size: f.size,
      kind,
      path: f.path,
      token: f.token,
      preview: kind === "image" || kind === "gif" ? api.localFileUrl(f.token) : undefined,
    };
  });
}

/** Pasted files. */
export function fromBlobs(files: File[]): Pending[] {
  return files.map((f) => {
    const kind = kindOf(f.name, f.type);
    const ext = f.type.split("/")[1] ?? "png";
    const name = f.name && f.name !== "image.png" ? f.name : `Pasted ${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}.${ext}`;
    return {
      key: crypto.randomUUID(),
      label: name,
      size: f.size,
      kind,
      blob: f,
      preview: kind === "image" || kind === "gif" ? URL.createObjectURL(f) : undefined,
    };
  });
}

async function blobOf(p: Pending): Promise<Blob> {
  if (p.blob) return p.blob;
  return (await fetch(api.localFileUrl(p.token!))).blob();
}

function toBase64(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",", 2)[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });
}

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);
}

/** The first frame of a video, small, and its size. */
async function videoPoster(src: string): Promise<{ thumb: string | null; width: number | null; height: number | null }> {
  const v = document.createElement("video");
  v.muted = true;
  v.preload = "auto";
  v.src = src;
  try {
    await new Promise<void>((ok, fail) => {
      v.onloadeddata = () => ok();
      v.onerror = () => fail(new Error("video"));
    });
    v.currentTime = Math.min(0.5, (v.duration || 1) / 10);
    await new Promise<void>((ok) => (v.onseeked = () => ok()));
    const scale = Math.min(1, 320 / v.videoWidth);
    const c = document.createElement("canvas");
    c.width = Math.round(v.videoWidth * scale);
    c.height = Math.round(v.videoHeight * scale);
    c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
    let thumb: string | null = null;
    for (const q of [0.7, 0.55, 0.4, 0.3]) {
      const url = c.toDataURL("image/jpeg", q);
      if (url.length <= THUMB_BYTES) {
        thumb = url;
        break;
      }
    }
    return { thumb, width: v.videoWidth || null, height: v.videoHeight || null };
  } finally {
    v.removeAttribute("src");
    v.load();
  }
}

const plain = (p: Pending, data?: string): OutgoingFile => ({
  path: p.path ?? null,
  data: data ?? null,
  name: p.label,
  mime: p.blob?.type || null,
  width: null,
  height: null,
  thumb: null,
});

/** Gets one waiting file ready to send. */
export async function prepare(p: Pending, { original, maxPx }: { original: boolean; maxPx: number }): Promise<OutgoingFile> {
  const base = p.path ? plain(p) : plain(p, await toBase64(p.blob!));
  try {
    if (p.kind === "video") {
      const src = p.blob ? URL.createObjectURL(p.blob) : api.localFileUrl(p.token!);
      const poster = await withTimeout(videoPoster(src).catch(() => null), 8000, null);
      if (p.blob) URL.revokeObjectURL(src);
      return poster ? { ...base, ...poster } : base;
    }
    if (p.kind !== "image" && p.kind !== "gif") return base;
    const blob = await blobOf(p);
    const bitmap = await createImageBitmap(blob);
    const { width, height } = bitmap;
    bitmap.close();
    const thumb = await shrinkImage(blob, { maxW: 40, maxH: 40, maxBytes: THUMB_BYTES });
    // GIFs keep their animation; originals stay as they are.
    if (p.kind === "gif" || original) return { ...base, width, height, thumb };
    const shrunk = await shrinkImage(blob, { maxW: maxPx, maxH: maxPx, maxBytes: 20 * 1024 * 1024 });
    if (!shrunk) return { ...base, width, height, thumb };
    const fit = Math.min(1, maxPx / width, maxPx / height);
    const mime = shrunk.slice(5, shrunk.indexOf(";"));
    const name = p.label.replace(/\.[^.]+$/, "") + (mime === "image/webp" ? ".webp" : ".jpg");
    return {
      path: null,
      data: shrunk.split(",", 2)[1] ?? "",
      name,
      mime,
      width: Math.round(width * fit),
      height: Math.round(height * fit),
      thumb,
    };
  } catch {
    return base;
  }
}
