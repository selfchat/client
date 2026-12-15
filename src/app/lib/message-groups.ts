/**
 * A long chat's messages in groups the browser can skip whole, so its work
 * doesn't grow with how far back you've scrolled.
 */
export interface MessageGroup<T> {
  key: string;
  messages: T[];
}

/** How many messages go in a group. */
export const GROUP_SIZE = 50;

/**
 * Splits messages into groups, keeping the ones they were in before: older
 * messages loading at the top get groups of their own and new ones join the
 * last, so no row moves to another group (which would make it again). A
 * group whose messages are the same keeps its list, so it isn't gone through.
 */
export function messageGroups<T extends { id: string }>(before: MessageGroup<T>[], messages: T[], keyOf: (id: string) => string = (id) => id): MessageGroup<T>[] {
  const was = new Map<string, string>();
  for (const g of before) for (const m of g.messages) was.set(keyOf(m.id), g.key);
  const used = new Set<string>();
  const groups: MessageGroup<T>[] = [];
  let now: MessageGroup<T> | undefined;
  for (const m of messages) {
    const id = keyOf(m.id);
    const old = was.get(id);
    const back = old !== undefined && old !== now?.key && !used.has(old);
    if (!now || back || (old === undefined && now.messages.length >= GROUP_SIZE)) {
      now = { key: back ? old : id, messages: [] };
      used.add(now.key);
      groups.push(now);
    }
    now.messages.push(m);
  }
  const lists = new Map(before.map((g) => [g.key, g]));
  return groups.map((g) => {
    const old = lists.get(g.key);
    return old && old.messages.length === g.messages.length && old.messages.every((m, i) => m === g.messages[i]) ? old : g;
  });
}
