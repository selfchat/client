/** Pictures sent together share one album. Run with `pnpm test:ui`. */
import assert from "node:assert/strict";
import test from "node:test";
import { MAX_TILES, albumLayout } from "./album.ts";

test("every row of an album fills all six columns", () => {
  for (let n = 1; n <= 9; n++) {
    const a = albumLayout(n);
    const cells = a.tiles.reduce((sum, t) => sum + t.cols * t.rows, 0);
    assert.equal(cells, 6 * a.rows, `${n} pictures`);
    assert.equal(a.tiles.length + a.more, n, `${n} pictures are all counted`);
  }
});

test("three pictures: one large, two stacked", () => {
  assert.deepEqual(albumLayout(3).tiles, [
    { cols: 4, rows: 2 },
    { cols: 2, rows: 1 },
    { cols: 2, rows: 1 },
  ]);
});

test("past six, the last tile says how many more", () => {
  const a = albumLayout(10);
  assert.equal(a.tiles.length, MAX_TILES);
  assert.equal(a.more, 4);
  assert.deepEqual(albumLayout(0), { tiles: [], rows: 0, more: 0 });
});
