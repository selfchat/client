/**
 * Drafts: what you'd typed in each chat, who you were replying to and the
 * files waiting to go. They stay when you switch chats, and the text,
 * reply and picked files (not pasted ones) survive a restart.
 */
import { create } from "zustand";
import type { Message } from "./api";
import type { Pending } from "../lib/outgoing";

export interface Draft {
  text: string;
  replyTo: Message | null;
  files: Pending[];
  /** Files from before a restart, to get ready again when the chat opens. */
  paths: string[];
}

const KEY = "selfchat.drafts";
const EMPTY: Draft = { text: "", replyTo: null, files: [], paths: [] };

/** Something worth calling a draft: text or files, not just a reply. */
export function hasDraft(d: Draft | undefined): d is Draft {
  return !!d && (d.text.trim() !== "" || d.files.length > 0 || d.paths.length > 0);
}

function load(): Record<string, Draft> {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, Partial<Draft>>;
    return Object.fromEntries(
      Object.entries(saved).map(([id, d]) => [id, { ...EMPTY, text: d.text ?? "", replyTo: d.replyTo ?? null, paths: d.paths ?? [] }]),
    );
  } catch {
    return {};
  }
}

function save(all: Record<string, Draft>) {
  try {
    const out: Record<string, Omit<Draft, "files">> = {};
    for (const [id, d] of Object.entries(all)) {
      const paths = [...d.paths, ...d.files.flatMap((f) => (f.path ? [f.path] : []))];
      if (d.text.trim() || d.replyTo || paths.length) out[id] = { text: d.text, replyTo: d.replyTo, paths };
    }
    localStorage.setItem(KEY, JSON.stringify(out));
  } catch {
    // Not saved; the draft still lasts until the app closes.
  }
}

interface DraftState {
  drafts: Record<string, Draft>;
  update: (chatId: string, change: Partial<Draft> | ((d: Draft) => Partial<Draft>)) => void;
}

export const useDrafts = create<DraftState>((set, get) => ({
  drafts: load(),
  update: (chatId, change) => {
    const was = get().drafts[chatId] ?? EMPTY;
    const next = { ...was, ...(typeof change === "function" ? change(was) : change) };
    const drafts = { ...get().drafts, [chatId]: next };
    set({ drafts });
    save(drafts);
  },
}));

/** A chat's draft, never undefined. */
export function useDraft(chatId: string): Draft {
  return useDrafts((s) => s.drafts[chatId]) ?? EMPTY;
}
