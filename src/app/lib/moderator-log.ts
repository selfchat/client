/**
 * What moderators did, in words, for Community settings › Moderator log.
 * Kept apart from the app so `pnpm test:ui` can check it.
 */
import type { ModeratorAction } from "../core/bindings";

/** A piece of the sentence; names stand out. */
export type LogPart = { text: string; strong?: boolean };

const strong = (text: string): LogPart => ({ text, strong: true });
const plain = (text: string): LogPart => ({ text });

/** "A", "A and B", "A, B and C". */
function listed(names: string[]): LogPart[] {
  return names.flatMap((n, i) => {
    const before = i === 0 ? [] : [plain(i === names.length - 1 ? " and " : ", ")];
    return [...before, strong(n)];
  });
}

const roles = (names: string[]) => [plain(names.length === 1 ? "the role " : "the roles "), ...listed(names)];

/**
 * The sentence for one entry: "Alice removed Bob". `by` and `name` are the
 * words for who did it and who it was done to ("You", "you", a name);
 * `channel` is the channel's name, if you can see it.
 */
export function logParts(action: ModeratorAction, by: string, name: string, channel?: string): LogPart[] {
  const who = [strong(by), plain(" ")];
  switch (action.type) {
    case "memberRemoved":
      return [...who, plain("removed "), strong(name)];
    case "memberBanned":
      return [...who, plain("banned "), strong(name)];
    case "memberUnbanned":
      return [...who, plain("lifted the ban on "), strong(name)];
    case "messageDeleted":
      return [...who, plain("deleted a message from "), strong(name), ...(channel ? [plain(" in "), strong(`#${channel}`)] : [])];
    case "rolesGiven": {
      const added = action.added ?? [];
      const removed = action.removed ?? [];
      if (!added.length && !removed.length) return [...who, plain("changed the roles of "), strong(name)];
      if (!removed.length) return [...who, plain("gave "), strong(name), plain(" "), ...roles(added)];
      const took = [plain("took "), ...roles(removed), plain(" from "), strong(name)];
      if (!added.length) return [...who, ...took];
      return [...who, plain("gave "), strong(name), plain(" "), ...roles(added), plain(" and took away "), ...roles(removed)];
    }
    case "roleCreated":
      return [...who, plain("made the role "), strong(action.role)];
    case "roleChanged":
      return [...who, plain("changed the role "), strong(action.role)];
    case "roleDeleted":
      return [...who, plain("deleted the role "), strong(action.role)];
    default:
      return [...who, plain("did something this version of selfchat doesn't know")];
  }
}

/** The whole sentence as text. */
export function logText(parts: LogPart[]): string {
  return parts.map((p) => p.text).join("");
}
