import assert from "node:assert/strict";
import test from "node:test";
import { tileGrid } from "./tile-grid.ts";

test("tiles are as big as the space allows", () => {
  // One fills the width, or the height where that's less.
  assert.deepEqual(tileGrid(1, 800, 900), { columns: 1, tile: 800 });
  assert.equal(tileGrid(1, 1600, 450).tile, 800);
  // Two sit side by side in a wide space and stack in a tall one.
  assert.equal(tileGrid(2, 1600, 600).columns, 2);
  assert.equal(tileGrid(2, 500, 900).columns, 1);
});

test("they always fit", () => {
  for (let n = 1; n <= 30; n++) {
    const { columns, tile } = tileGrid(n, 1000, 600);
    const rows = Math.ceil(n / columns);
    assert.ok(tile > 0 && tile * columns + 8 * (columns - 1) <= 1000);
    assert.ok((tile * 9) / 16 * rows + 8 * (rows - 1) <= 600, `${n} tiles`);
  }
  assert.equal(tileGrid(3, 0, 0).tile, 0);
});
