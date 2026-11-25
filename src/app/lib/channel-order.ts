/**
 * Moving channels and categories around in a community: the one rule behind
 * dragging, the keyboard menu and the sample store. Channels sit either
 * outside any category (`category: null`, the loose list at the top) or in
 * one category's list. Everything here returns a new layout and never edits
 * the one it's given.
 */

/** The parts of a community that say where channels are. */
export interface Layout {
  /** Channels outside any category, in order. */
  loose: string[];
  categories: { id: string; channels: string[] }[];
}

/** A spot for a channel: in a category (or the loose list when `null`), at a position. */
export interface Place {
  category: string | null;
  /** Where it ends up in that list, counting without the channel itself. */
  index: number;
}

/** Where a channel is now. */
export function placeOf(layout: Layout, channelId: string): Place | null {
  const loose = layout.loose.indexOf(channelId);
  if (loose >= 0) return { category: null, index: loose };
  for (const k of layout.categories) {
    const index = k.channels.indexOf(channelId);
    if (index >= 0) return { category: k.id, index };
  }
  return null;
}

/** The channels in a list: the loose one, or a category's. */
export function listOf(layout: Layout, category: string | null): string[] | null {
  if (category === null) return layout.loose;
  return layout.categories.find((k) => k.id === category)?.channels ?? null;
}

function insert(list: string[], channelId: string, index: number): string[] {
  const at = Math.max(0, Math.min(index, list.length));
  return [...list.slice(0, at), channelId, ...list.slice(at)];
}

/**
 * Move a channel from wherever it is to `to`: within its list, to another
 * category (empty or not), out of every category into the loose list, or back.
 * An unknown channel or category leaves the layout as it is.
 */
export function moveChannel<L extends Layout>(layout: L, channelId: string, to: Place): L {
  if (!placeOf(layout, channelId) || listOf(layout, to.category) === null) return layout;
  const without = (list: string[]) => list.filter((id) => id !== channelId);
  return {
    ...layout,
    loose: to.category === null ? insert(without(layout.loose), channelId, to.index) : without(layout.loose),
    categories: layout.categories.map((k) => ({
      ...k,
      channels: k.id === to.category ? insert(without(k.channels), channelId, to.index) : without(k.channels),
    })),
  };
}

/** Move a category (with its channels) to a position among the categories. */
export function moveCategory<L extends Layout>(layout: L, categoryId: string, index: number): L {
  const category = layout.categories.find((k) => k.id === categoryId);
  if (!category) return layout;
  const others = layout.categories.filter((k) => k.id !== categoryId);
  const at = Math.max(0, Math.min(index, others.length));
  return { ...layout, categories: [...others.slice(0, at), category, ...others.slice(at)] };
}

/** Whether two places are the same spot. */
export function samePlace(a: Place, b: Place): boolean {
  return a.category === b.category && a.index === b.index;
}

/** One step up or down inside the channel's own list, or `null` at the end. */
export function stepOf(layout: Layout, channelId: string, direction: -1 | 1): Place | null {
  const here = placeOf(layout, channelId);
  const list = here && listOf(layout, here.category);
  if (!here || !list) return null;
  const index = here.index + direction;
  return index < 0 || index >= list.length ? null : { category: here.category, index };
}

/** One step up or down among the categories, or `null` at the end. */
export function categoryStep(layout: Layout, categoryId: string, direction: -1 | 1): number | null {
  const at = layout.categories.findIndex((k) => k.id === categoryId);
  const index = at + direction;
  return at < 0 || index < 0 || index >= layout.categories.length ? null : index;
}
