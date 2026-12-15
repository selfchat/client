/**
 * What you're watching in a call: any number of shared screens, one of them
 * large (or all side by side), or someone's camera. It lasts while the call
 * does, so going to another page keeps it, in the small player
 * (`stream-player.tsx`), until you go back or stop watching.
 */
import { create } from "zustand";

export interface Watching {
  /** The call it's for: another call starts afresh. */
  call: string | null;
  /** The people whose screens you're watching, in the order you picked them. */
  streams: string[];
  /** The one shown large; null shows them all side by side. */
  focus: string | null;
  /** Someone's camera shown large instead, if anyone's. */
  camera: string | null;
}

const NOTHING: Watching = { call: null, streams: [], focus: null, camera: null };

export const useWatching = create<Watching>(() => NOTHING);

const set = (change: (w: Watching) => Partial<Watching>) => useWatching.setState((w) => ({ ...w, ...change(w) }));

/** Only this person's screen. */
export const watchOnly = (person: string) => set(() => ({ streams: [person], focus: person, camera: null }));

/** This person's screen as well as the others, shown large. */
export const watchToo = (person: string) =>
  set((w) => ({ streams: w.streams.includes(person) ? w.streams : [...w.streams, person], focus: person, camera: null }));

/** Stops watching one screen; the others stay. */
export const stopWatching = (person: string) =>
  set((w) => {
    const streams = w.streams.filter((p) => p !== person);
    return { streams, focus: w.focus === person ? (streams[0] ?? null) : w.focus };
  });

/** Shows one of the screens you're watching large, or (null) all of them side by side. */
export const focusOn = (person: string | null) => set(() => ({ focus: person, camera: null }));

/** Shows someone's camera large, or (null) goes back. */
export const watchCamera = (person: string | null) => set(() => ({ camera: person }));

/** Back to everyone: nothing large, nothing watched. */
export const stopWatchingAll = () => set(() => ({ streams: [], focus: null, camera: null }));

/** A call started or ended: what you watched goes with it. */
export function forCall(call: string | null) {
  if (useWatching.getState().call !== call) useWatching.setState({ ...NOTHING, call });
}

/** Of what you're watching, what's still shared: the order kept, and what's large. */
export function watchedOf(w: Watching, live: string[]): { streams: string[]; focus: string | null } {
  const streams = w.streams.filter((p) => live.includes(p));
  const focus = w.focus && streams.includes(w.focus) ? w.focus : streams.length === 1 ? streams[0]! : null;
  return { streams, focus };
}
