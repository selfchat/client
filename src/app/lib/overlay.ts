/** Who the in-game overlay shows. */
import type { OverlayPerson, OverlayView } from "../core/bindings";

/** Who's talking now, as the call says it. */
export interface Talking {
  me: boolean;
  /** The other person, in a call between two. */
  them: boolean;
  talking: string[];
}

/** More than this would cover the game. */
export const MOST = 8;

export interface Shown extends OverlayPerson {
  talks: boolean;
}

/**
 * The people to show, in the call's order so nobody jumps about. Whoever's
 * talking always has a place; `more` is how many quiet ones don't fit.
 */
export function overlayPeople(view: Pick<OverlayView, "people" | "direct" | "onlyTalking">, now: Talking): { people: Shown[]; more: number } {
  const all = view.people.map((p) => ({ ...p, talks: p.you ? now.me : view.direct ? now.them : now.talking.includes(p.id) }));
  const talkers = all.filter((p) => p.talks);
  if (view.onlyTalking) return { people: talkers.slice(0, MOST), more: 0 };
  let room = MOST - talkers.length;
  const people = all.filter((p) => p.talks || room-- > 0).slice(0, MOST);
  return { people, more: all.length - people.length };
}
