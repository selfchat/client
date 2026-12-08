/**
 * The column of communities: order and folders. Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { addToFolder, changeFolder, folderOf, newFolder, railOf, removeFolder, reorder, reorderFolder, search, takeOut, type RailEntry } from "./rail.ts";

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
