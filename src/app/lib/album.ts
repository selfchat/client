/**
 * How several pictures sent together are laid out: one album on a six-column
 * grid. Kept apart from the component so `pnpm test:ui` can check it.
 *
 * - 2: side by side
 * - 3: one large on the left, two stacked on the right
 * - 4: two by two
 * - 5: two on top, three below
 * - 6 or more: three and three, the last one saying how many more ("+4")
 */

export interface Tile {
  /** Columns of six, and rows, the tile takes. */
  cols: number;
  rows: number;
}

export interface Album {
  tiles: Tile[];
  /** Rows in the grid. */
  rows: number;
  /** Pictures not shown as a tile: the last tile says "+more". */
  more: number;
}

export const MAX_TILES = 6;

export function albumLayout(count: number): Album {
  const n = Math.max(0, count);
  const tile = (cols: number, rows = 1): Tile => ({ cols, rows });
  switch (n) {
    case 0:
      return { tiles: [], rows: 0, more: 0 };
    case 1:
      return { tiles: [tile(6)], rows: 1, more: 0 };
    case 2:
      return { tiles: [tile(3), tile(3)], rows: 1, more: 0 };
    case 3:
      return { tiles: [tile(4, 2), tile(2), tile(2)], rows: 2, more: 0 };
    case 4:
      return { tiles: [tile(3), tile(3), tile(3), tile(3)], rows: 2, more: 0 };
    case 5:
      return { tiles: [tile(3), tile(3), tile(2), tile(2), tile(2)], rows: 2, more: 0 };
    default:
      return { tiles: Array.from({ length: MAX_TILES }, () => tile(2)), rows: 2, more: n - MAX_TILES };
  }
}
