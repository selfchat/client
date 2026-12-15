/** Keeping a long list of messages the same where nothing changed. */
import { replaceEqualDeep } from "@tanstack/react-query";

/**
 * The new list, with the same object as before for every message that
 * didn't change, and the same list if none did. Messages are matched by id,
 * not by place: older ones loading at the top move all the others down, and
 * matching by place would draw every row again.
 */
export function sameMessages<T extends { id: string }>(old: T[] | undefined, now: T[]): T[] {
  if (!old || old === now) return now;
  const before = new Map(old.map((m) => [m.id, m]));
  const list = now.map((m) => {
    const was = before.get(m.id);
    return was ? replaceEqualDeep(was, m) : m;
  });
  return list.length === old.length && list.every((m, i) => m === old[i]) ? old : list;
}
