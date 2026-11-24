/**
 * Your own sound for new messages, instead of selfchat's chime: a short
 * audio file you pick, kept on this device. selfchat's own sounds are made
 * in code (AGENTS.md › Sounds); this file is the one exception, and it's
 * yours.
 */
import { create } from "zustand";

const KEY = "selfchat.customSound";
/** Largest file accepted. */
export const MAX_BYTES = 1024 * 1024;
/** Longest sound accepted, in seconds. */
export const MAX_SECONDS = 5;

export interface CustomSound {
  name: string;
  /** A data URL. */
  data: string;
}

function saved(): CustomSound | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as CustomSound) : null;
  } catch {
    return null;
  }
}

export const useCustomSound = create<{ sound: CustomSound | null; set: (s: CustomSound | null) => void }>((set) => ({
  sound: saved(),
  set: (sound) => {
    try {
      if (sound) localStorage.setItem(KEY, JSON.stringify(sound));
      else localStorage.removeItem(KEY);
    } catch {
      // Not remembered; it still plays until selfchat closes.
    }
    set({ sound });
  },
}));

/** Reads a picked file, checking it's a short sound that plays. */
export async function readSoundFile(file: File, decode: (data: ArrayBuffer) => Promise<AudioBuffer>): Promise<CustomSound> {
  if (file.size > MAX_BYTES) throw new Error("Pick a sound under 1 MB.");
  if (file.type && !file.type.startsWith("audio/")) throw new Error("That isn't a sound file.");
  const bytes = await file.arrayBuffer();
  let buffer: AudioBuffer;
  try {
    buffer = await decode(bytes.slice(0));
  } catch {
    throw new Error("That sound couldn't be played. Try an MP3, WAV or OGG file.");
  }
  if (buffer.duration > MAX_SECONDS) throw new Error(`Pick a sound up to ${MAX_SECONDS} seconds long.`);
  const data = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("That file couldn't be read."));
    r.readAsDataURL(file);
  });
  return { name: file.name, data };
}
