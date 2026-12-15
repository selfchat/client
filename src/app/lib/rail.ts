/**
 * The column of communities: your order and your folders, kept in your
 * settings (`communityRail`) so they follow you to your other devices.
 * Communities never see it. Pure functions, so the rules are tested
 * (`rail.test.ts`).
 */
import type { RailEntry } from "../core/bindings";

export type { RailEntry };
export type Folder = Extract<RailEntry, { kind: "folder" }>;

/** The colours a folder can have: the role colours' names. */
export const FOLDER_COLORS = ["volt", "aqua", "sky", "lilac", "rose", "amber"] as const;
export type FolderColor = (typeof FOLDER_COLORS)[number];

export function folderColor(f: Folder): FolderColor {
  return (FOLDER_COLORS as readonly string[]).includes(f.color) ? (f.color as FolderColor) : "sky";
}

/** Each entry's key in the column: a community's id, or `folder:` and the folder's. */
export function keyOf(e: RailEntry): string {
  return e.kind === "folder" ? `folder:${e.id}` : e.id;
}

/**
 * The column as it is: the saved order with communities you've left taken
 * out (and folders left empty), and ones it doesn't have yet at the end.
 */
export function railOf(saved: RailEntry[], ids: string[]): RailEntry[] {
  const known = new Set(ids);
  const placed = new Set<string>();
  const out: RailEntry[] = [];
  for (const e of saved) {
    if (e.kind === "community") {
      if (known.has(e.id) && !placed.has(e.id)) {
        placed.add(e.id);
        out.push(e);
      }
    } else {
      const communities = e.communities.filter((id) => known.has(id) && !placed.has(id));
      communities.forEach((id) => placed.add(id));
      if (communities.length) out.push({ ...e, communities });
    }
  }
  for (const id of ids) if (!placed.has(id)) out.push({ kind: "community", id });
  return out;
}

/** The folder a community is in, if any. */
export function folderOf(rail: RailEntry[], communityId: string): Folder | undefined {
  return rail.find((e): e is Folder => e.kind === "folder" && e.communities.includes(communityId));
}

/** Measure the main list only. The item being dragged moves inside its
 * folder, so its own rectangle cannot tell us where it will land. */
export function folderDrop(rows: { key: string; top: number; bottom: number }[], source: string, y: number) {
  for (const [index, row] of rows.entries()) {
    if (y < row.top) return { index };
    if (y > row.bottom) continue;
    const edge = Math.min(44, row.bottom - row.top) * 0.28;
    if (y < row.top + edge) return { index };
    if (y > row.bottom - edge) return { index: index + 1 };
    return row.key === source ? null : { target: row.key };
  }
  return { index: rows.length };
}

/** Insert at a gap counted before removing the possibly empty source folder. */
export function takeOutAt(rail: RailEntry[], id: string, index: number): RailEntry[] {
  if (!folderOf(rail, id)) return rail;
  return [...without(rail.slice(0, index), id), { kind: "community", id }, ...without(rail.slice(index), id)];
}

/** Takes a community out of wherever it is (dropping a folder it leaves empty). */
function without(rail: RailEntry[], communityId: string): RailEntry[] {
  return rail.flatMap((e): RailEntry[] => {
    if (e.kind === "community") return e.id === communityId ? [] : [e];
    const communities = e.communities.filter((id) => id !== communityId);
    return communities.length ? [{ ...e, communities }] : [];
  });
}

/** A new folder holding `communityId` (and `with`, if given), where the community was. */
export function newFolder(rail: RailEntry[], communityId: string, folder: { id: string; name: string; color: FolderColor }, also?: string): RailEntry[] {
  const at = rail.findIndex((e) => (e.kind === "community" ? e.id === communityId : e.communities.includes(communityId)));
  const made: Folder = { kind: "folder", id: folder.id, name: folder.name, color: folder.color, communities: also ? [communityId, also] : [communityId] };
  let rest = without(rail, communityId);
  if (also) rest = without(rest, also);
  // Where the community was, counted among what's left.
  const before = rail.slice(0, Math.max(0, at)).filter((e) => rest.some((r) => keyOf(r) === keyOf(e))).length;
  return [...rest.slice(0, before), made, ...rest.slice(before)];
}

/** Moves a community to the end of a folder. */
export function addToFolder(rail: RailEntry[], communityId: string, folderId: string): RailEntry[] {
  if (folderOf(rail, communityId)?.id === folderId) return rail;
  const rest = without(rail, communityId);
  return rest.map((e) => (e.kind === "folder" && e.id === folderId ? { ...e, communities: [...e.communities, communityId] } : e));
}

/** Takes a community out of its folder, to just after the folder (or where the folder was, if it's now empty). */
export function takeOut(rail: RailEntry[], communityId: string): RailEntry[] {
  const folder = folderOf(rail, communityId);
  if (!folder) return rail;
  const out: RailEntry[] = [];
  for (const e of rail) {
    if (e.kind === "folder" && e.id === folder.id) {
      const left = e.communities.filter((id) => id !== communityId);
      if (left.length) out.push({ ...e, communities: left });
      out.push({ kind: "community", id: communityId });
    } else out.push(e);
  }
  return out;
}

/** Removes a folder, keeping its communities where it was. */
export function removeFolder(rail: RailEntry[], folderId: string): RailEntry[] {
  return rail.flatMap((e): RailEntry[] =>
    e.kind === "folder" && e.id === folderId ? e.communities.map((id) => ({ kind: "community", id })) : [e],
  );
}

export function changeFolder(rail: RailEntry[], folderId: string, change: { name?: string; color?: FolderColor }): RailEntry[] {
  return rail.map((e) =>
    e.kind === "folder" && e.id === folderId ? { ...e, name: change.name?.trim() || e.name, color: change.color ?? e.color } : e,
  );
}

/** The column in this order of keys (see `keyOf`). */
export function reorder(rail: RailEntry[], keys: string[]): RailEntry[] {
  const byKey = new Map(rail.map((e) => [keyOf(e), e]));
  const out = keys.map((k) => byKey.get(k)).filter((e): e is RailEntry => !!e);
  // Anything the new order forgot stays, at the end.
  for (const e of rail) if (!keys.includes(keyOf(e))) out.push(e);
  return out;
}

/** A folder's communities in this order. */
export function reorderFolder(rail: RailEntry[], folderId: string, ids: string[]): RailEntry[] {
  return rail.map((e) =>
    e.kind === "folder" && e.id === folderId ? { ...e, communities: [...ids.filter((id) => e.communities.includes(id)), ...e.communities.filter((id) => !ids.includes(id))] } : e,
  );
}

/** Communities whose name has these words, best first: names starting with them, then the rest. */
export function search<T extends { id: string; name: string }>(communities: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return communities;
  const words = q.split(/\s+/);
  const hits = communities.filter((c) => words.every((w) => c.name.toLowerCase().includes(w)));
  return [...hits.filter((c) => c.name.toLowerCase().startsWith(q)), ...hits.filter((c) => !c.name.toLowerCase().startsWith(q))];
}
