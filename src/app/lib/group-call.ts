/**
 * Group calls in words: who's in the call going on in a group, for the Join
 * button in the chat list and the chat's header. Kept apart from the
 * components so `pnpm test:ui` can check it.
 */
import type { ChatSummary } from "../core/bindings";

/** "Alice", "Alice and Bob", or "Alice, Bob and 2 more". */
export function whoText(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

/** The people in a group's call besides you, by name, and whether you're in it (on another device). */
export function peopleInCall(
  chat: Pick<ChatSummary, "groupCall" | "members">,
  meId: string | null | undefined,
): { names: string[]; ids: string[]; me: boolean } {
  const going = chat.groupCall;
  if (!going) return { names: [], ids: [], me: false };
  const ids = going.people.filter((id) => id !== meId);
  return {
    names: ids.map((id) => chat.members.find((m) => m.identityId === id)?.name ?? "Someone"),
    ids,
    me: !!meId && going.people.includes(meId),
  };
}

/** What the chat list's row says while a call is going: "Alice and Bob are in a call". */
export function callRowText(chat: Pick<ChatSummary, "groupCall" | "members">, meId: string | null | undefined): string | null {
  if (!chat.groupCall) return null;
  const { names, me } = peopleInCall(chat, meId);
  if (names.length === 0) return me ? "You're in a call" : "A call is going";
  return `${whoText(names)} ${names.length === 1 ? "is" : "are"} in a call`;
}
