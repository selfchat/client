/**
 * The column of communities: order and folders. Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { folderDrop, takeOutAt, addToFolder, changeFolder, folderOf, newFolder, railOf, removeFolder, reorder, reorderFolder, search, takeOut, type RailEntry } from "./rail.ts";

const c = (id: string): RailEntry => ({ kind: "community", id });
const ids = (rail: RailEntry[]) => rail.map((e) => (e.kind === "folder" ? `[${e.name}: ${e.communities.join(" ")}]` : e.id)).join(" ");

test("the saved column, with new communities at the end and gone ones out", () => {
  const saved: RailEntry[] = [c("b"), { kind: "folder", id: "f", name: "Games", color: "sky", communities: ["x", "a"] }, c("gone")];
  assert.equal(ids(railOf(saved, ["a", "b", "new"])), "b [Games: a] new");
  assert.equal(ids(railOf([{ kind: "folder", id: "f", name: "Empty", color: "sky", communities: ["x"] }], ["a"])), "a", "empty folders go");
});

test("making a folder keeps its place", () => {
  const rail = [c("a"), c("b"), c("c")];
  const made = newFolder(rail, "b", { id: "f", name: "Games", color: "rose" }, "c");
  assert.equal(ids(made), "a [Games: b c]");
  assert.equal(folderOf(made, "c")?.id, "f");
});

test("moving in and out of folders", () => {
  let rail = newFolder([c("a"), c("b"), c("c")], "a", { id: "f", name: "Games", color: "sky" });
  rail = addToFolder(rail, "c", "f");
  assert.equal(ids(rail), "[Games: a c] b");
  rail = takeOut(rail, "a");
  assert.equal(ids(rail), "[Games: c] a b");
  rail = takeOut(rail, "c");
  assert.equal(ids(rail), "c a b", "a folder left empty goes");
});

test("removing, renaming and reordering", () => {
  let rail = newFolder([c("a"), c("b"), c("c")], "b", { id: "f", name: "Games", color: "sky" }, "c");
  rail = changeFolder(rail, "f", { name: "  Play ", color: "amber" });
  assert.equal(ids(rail), "a [Play: b c]");
  rail = reorderFolder(rail, "f", ["c", "b"]);
  rail = reorder(rail, ["folder:f", "a"]);
  assert.equal(ids(rail), "[Play: c b] a");
  assert.equal(ids(removeFolder(rail, "f")), "c b a");
});

test("search finds by words, names that start with them first", () => {
  const list = [
    { id: "1", name: "The book club" },
    { id: "2", name: "Books and tea" },
    { id: "3", name: "Climbing" },
  ];
  assert.deepEqual(
    search(list, "book").map((x) => x.id),
    ["2", "1"],
  );
  assert.deepEqual(
    search(list, "club book").map((x) => x.id),
    ["1"],
  );
  assert.equal(search(list, " ").length, 3);
});

test("dragging out lands in the chosen gap, even when the source disappears", () => {
  const rail = newFolder(["a", "b", "c", "d"].map(c), "b", { id: "f", name: "Games", color: "sky" });
  assert.equal(ids(takeOutAt(rail, "b", 0)), "b a c d");
  assert.equal(ids(takeOutAt(rail, "b", 3)), "a c b d");
  assert.equal(ids(takeOutAt(rail, "b", 4)), "a c d b");
  const two = addToFolder(rail, "d", "f");
  assert.equal(ids(takeOutAt(two, "b", 3)), "a [Games: d] c b");
  assert.equal(ids(newFolder(two, "a", { id: "g", name: "New", color: "rose" }, "b")), "[New: a b] [Games: d] c");
  assert.equal(ids(addToFolder(newFolder(rail, "a", { id: "g", name: "New", color: "rose" }), "b", "g")), "[New: a b] c d");
});

test("folder drops distinguish gaps, the source, communities and open or closed folders", () => {
  const at = (y: number) => folderDrop([
    { key: "folder:f", top: 0, bottom: 150 },
    { key: "a", top: 158, bottom: 202 },
    { key: "folder:g", top: 210, bottom: 254 },
    { key: "folder:h", top: 262, bottom: 460 },
  ], "folder:f", y);
  assert.deepEqual(at(-1), { index: 0 });
  assert.equal(at(100), null);
  assert.deepEqual(at(154), { index: 1 });
  assert.deepEqual(at(180), { target: "a" });
  assert.deepEqual(at(200), { index: 2 });
  assert.deepEqual(at(232), { target: "folder:g" });
  assert.deepEqual(at(400), { target: "folder:h" });
  assert.deepEqual(at(480), { index: 4 });
});

test("custom folder colours survive saving, reordering and renaming", () => {
  const rail = newFolder([c("a"), c("b")], "b", { id: "f", name: "Games", color: "sky" });
  const saved = changeFolder(rail, "f", { color: "#123456" });
  const restored = railOf(reorder(saved, ["folder:f", "a"]), ["a", "b"]);
  assert.equal(folderOf(changeFolder(restored, "f", { name: "Art" }), "b")?.color, "#123456");
  assert.equal(folderOf(rail, "b")?.color, "sky");
});
