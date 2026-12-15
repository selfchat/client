import type { Mailbox } from "../core/api";

/**
 * What to call one of your mailboxes: "This device" for the built-in one
 * here, the name you gave it, another device's built-in one, or its short
 * id. Used everywhere a mailbox is listed.
 */
export function mailboxName(n: Mailbox) {
  if (n.builtin) return "This device";
  if (n.selfchat) return "selfchat's mailbox server";
  if (n.name) return n.name;
  if (n.builtinOn) return `Built-in mailbox on ${n.builtinOn}`;
  return `${n.id.slice(0, 12)}…`;
}

/** A mailbox that runs inside the app (here or on another device of yours), not a mailbox server. */
export function isBuiltIn(n: Mailbox) {
  return n.builtin || !!n.builtinOn;
}
