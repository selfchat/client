/**
 * How many tiles fit side by side so each is as big as it can be, in a
 * space of this size: tiles are 16 by 9 with `gap` between them.
 */
export function tileGrid(count: number, width: number, height: number, gap = 8): { columns: number; tile: number } {
  let best = { columns: 1, tile: 0 };
  for (let columns = 1; columns <= Math.max(1, count); columns++) {
    const rows = Math.ceil(count / columns);
    const wide = (width - gap * (columns - 1)) / columns;
    const high = ((height - gap * (rows - 1)) / rows) * (16 / 9);
    const tile = Math.floor(Math.max(0, Math.min(wide, high)));
    if (tile > best.tile) best = { columns, tile };
  }
  return best;
}
