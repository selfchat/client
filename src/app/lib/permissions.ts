/**
 * Roles and permissions in a community, as the app shows them: the words
 * for each permission, how they're grouped, and the rules that decide what
 * someone may do. The desktop app gets what you may do from the core, which
 * uses the protocol's own function (`selfchat_proto::community::permissions`);
 * `permissionsFor` here is the same rules, for the browser preview and for
 * showing what a role would allow. Keep the two the same.
 */
import type { OverrideTarget, Permission, PermissionOverride } from "../core/bindings";

export type { OverrideTarget, Permission, PermissionOverride };

/** The role every member has. */
export const EVERYONE = "everyone";

export function privateChannelRules(roles: string[]): PermissionOverride[] {
  return [
    { who: { kind: "role", id: EVERYONE }, allow: [], deny: ["viewChannel"] },
    ...roles.map((id): PermissionOverride => ({ who: { kind: "role", id }, allow: ["viewChannel"], deny: [] })),
  ];
}

/** Whether a channel is private: everyone is kept from seeing it (by its own permissions, or its category's when it follows them). */
export function isPrivate(overrides: PermissionOverride[]): boolean {
  return overrides.some((o) => o.who.kind === "role" && o.who.id === EVERYONE && !!o.deny?.includes("viewChannel"));
}

/** Every permission, in the order they're listed. */
export const ALL_PERMISSIONS: Permission[] = [
  "viewChannel",
  "sendMessages",
  "attachFiles",
  "addReactions",
  "mentionEveryone",
  "manageMessages",
  "joinVoice",
  "speak",
  "muteOthers",
  "moveOthers",
  "manageChannels",
  "manageRoles",
  "invite",
  "removeMembers",
  "banMembers",
  "manageEmoji",
  "seeServerVersion",
  "manageCommunity",
];

/** What a channel or category can change; the rest only follow roles. */
export const PER_CHANNEL: ReadonlySet<Permission> = new Set<Permission>([
  "viewChannel",
  "sendMessages",
  "attachFiles",
  "addReactions",
  "mentionEveryone",
  "manageMessages",
  "joinVoice",
  "speak",
  "muteOthers",
  "moveOthers",
  "manageChannels",
]);

/** A permission in words: its title, and what it lets people do. */
export const PERMISSION_TEXT: Record<Exclude<Permission, "unknown">, { title: string; detail: string }> = {
  viewChannel: { title: "See channels", detail: "See channels and read their messages." },
  manageChannels: { title: "Manage channels", detail: "Add, change, move and delete channels and categories, and choose who can do what in them." },
  sendMessages: { title: "Send messages", detail: "Write in channels." },
  attachFiles: { title: "Send files", detail: "Send pictures, videos and other files." },
  addReactions: { title: "Add reactions", detail: "React to messages with emoji." },
  mentionEveryone: { title: "Mention everyone", detail: "Notify every member at once." },
  manageMessages: { title: "Manage messages", detail: "Delete and pin other people's messages, and see reports and the moderator log." },
  joinVoice: { title: "Join voice channels", detail: "Go into voice channels and listen." },
  speak: { title: "Talk", detail: "Be heard in voice channels." },
  muteOthers: { title: "Turn off others' microphones", detail: "Silence someone in a voice channel." },
  moveOthers: { title: "Move people", detail: "Move someone to another voice channel or take them out of voice." },
  invite: { title: "Invite people", detail: "Make invite links." },
  removeMembers: { title: "Remove people", detail: "Remove people whose roles are below theirs." },
  banMembers: { title: "Ban people", detail: "Remove people for good, so they can't join again, and lift bans." },
  manageEmoji: { title: "Manage emoji", detail: "Add, rename and remove the community's own emoji." },
  seeServerVersion: { title: "See the server's version", detail: "See which version the community server runs, and whether an update is out." },
  manageRoles: { title: "Manage roles", detail: "Make and change roles below their own, and give them to people." },
  manageCommunity: { title: "Manage the community", detail: "Everything, everywhere, like the owner (but they can't remove the owner)." },
};

/** Permissions grouped as the role editor lists them. */
export const PERMISSION_GROUPS: { title: string; permissions: Permission[] }[] = [
  { title: "Channels", permissions: ["viewChannel", "manageChannels"] },
  { title: "Messages", permissions: ["sendMessages", "attachFiles", "addReactions", "mentionEveryone", "manageMessages"] },
  { title: "Voice", permissions: ["joinVoice", "speak", "muteOthers", "moveOthers"] },
  { title: "Members", permissions: ["invite", "removeMembers", "banMembers", "manageRoles"] },
  { title: "Community", permissions: ["manageEmoji", "seeServerVersion", "manageCommunity"] },
];

export function permissionTitle(p: Permission): string {
  return p === "unknown" ? "Something newer" : PERMISSION_TEXT[p].title;
}

/** A role as the rules need it. */
export interface RoleRules {
  id: string;
  position: number;
  permissions: Permission[];
}

/** Someone in a community, as the rules need them. */
export interface Who {
  identity: string;
  owner: boolean;
  /** Their roles, besides everyone. */
  roles: string[];
}

/** Where a permission is asked about: the community as a whole, a category, or a channel. */
export type At =
  | { kind: "community" }
  | { kind: "category"; overrides: PermissionOverride[] }
  | { kind: "channel"; overrides: PermissionOverride[]; followsCategory: boolean; category: PermissionOverride[] | null };

const all = () => new Set<Permission>(ALL_PERMISSIONS);

/** What `who` may do at `at`, given the community's roles. */
export function permissionsFor(who: Who, roles: RoleRules[], at: At = { kind: "community" }): Set<Permission> {
  if (who.owner) return all();
  const has = (id: string) => id === EVERYONE || who.roles.includes(id);
  const set = new Set<Permission>(roles.filter((r) => has(r.id)).flatMap((r) => r.permissions).filter((p) => p !== "unknown"));
  if (set.has("manageCommunity")) return all();
  const overrides =
    at.kind === "community"
      ? null
      : at.kind === "category"
        ? at.overrides
        : at.followsCategory && at.category
          ? at.category
          : at.overrides;
  if (overrides) {
    const apply = (deny: Permission[], allow: Permission[]) => {
      for (const p of deny) if (PER_CHANNEL.has(p)) set.delete(p);
      for (const p of allow) if (PER_CHANNEL.has(p)) set.add(p);
    };
    const isRole = (o: PermissionOverride, test: (id: string) => boolean) => o.who.kind === "role" && test(o.who.id);
    for (const o of overrides.filter((o) => isRole(o, (id) => id === EVERYONE))) apply(o.deny ?? [], o.allow ?? []);
    const theirs = overrides.filter((o) => isRole(o, (id) => id !== EVERYONE && has(id)));
    apply(
      theirs.flatMap((o) => o.deny ?? []),
      theirs.flatMap((o) => o.allow ?? []),
    );
    for (const o of overrides.filter((o) => o.who.kind === "member" && o.who.identity === who.identity)) apply(o.deny ?? [], o.allow ?? []);
  }
  if (at.kind === "channel" && !set.has("viewChannel")) {
    for (const p of PER_CHANNEL) set.delete(p);
  }
  return set;
}

/** Where someone stands: their highest role's position, above every role for the owner. */
export function rankOf(who: Who, roles: RoleRules[]): number {
  if (who.owner) return Number.MAX_SAFE_INTEGER;
  return Math.max(0, ...roles.filter((r) => who.roles.includes(r.id)).map((r) => r.position));
}

/** What an override says about one permission. */
export type Choice = "allow" | "deny" | "follow";

export function choiceIn(o: PermissionOverride | undefined, p: Permission): Choice {
  if (o?.allow?.includes(p)) return "allow";
  if (o?.deny?.includes(p)) return "deny";
  return "follow";
}

/** The override with one permission set to `choice`. */
export function withChoice(o: PermissionOverride, p: Permission, choice: Choice): PermissionOverride {
  const allow = (o.allow ?? []).filter((x) => x !== p);
  const deny = (o.deny ?? []).filter((x) => x !== p);
  if (choice === "allow") allow.push(p);
  if (choice === "deny") deny.push(p);
  return { who: o.who, allow, deny };
}

export function sameTarget(a: OverrideTarget, b: OverrideTarget): boolean {
  return a.kind === "role" ? b.kind === "role" && a.id === b.id : b.kind === "member" && a.identity === b.identity;
}
