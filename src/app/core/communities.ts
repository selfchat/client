/**
 * Communities in the app: your communities, their channels, categories, roles
 * and members. The desktop app reads them from their community servers and
 * keeps them up to date from the core's events; the browser preview fills
 * this from sample data (`mock-communities.ts`).
 */
import { create } from "zustand";
import { moveCategory, moveChannel, type Place } from "../lib/channel-order";
import { AVATAR_COLORS, api, type Contact } from "./api";
import type { CommunityView } from "./bindings";
import { errorMessage } from "./errors";
import { sampleCommunities } from "./mock-communities";

/** Real communities, on community servers (not the preview's samples). */
export const LIVE = api.kind === "tauri";

/** The colours a role can have: the brand's role tokens. */
export type RoleColor = "volt" | "aqua" | "sky" | "lilac" | "rose" | "amber";

export interface Role {
  id: string;
  name: string;
  color: RoleColor | null;
  /** The person who made the community. */
  owner?: boolean;
  /** Can add, move and rename channels and categories. */
  manageChannels: boolean;
  /** Listed in its own group in the members panel. */
  listed: boolean;
}

export type MemberStatus = "online" | "away" | "busy" | "offline";

export interface Member {
  id: string;
  name: string;
  color: string;
  /** The colour of their name, if they chose one. */
  nameColor?: string | null;
  /** Their highest role. */
  role: string | null;
  status: MemberStatus;
  about?: string;
}

export interface Channel {
  id: string;
  name: string;
  kind: "text" | "voice";
  topic?: string;
  /** Messages you haven't read. */
  unread: number;
  /** Of those, how many mention you. */
  mentions: number;
  muted: boolean;
  /** Voice channels: who is in it (not counting you). */
  voice: string[];
  /** Of those, whose microphone is off. */
  voiceMuted?: string[];
}

export interface Category {
  id: string;
  name: string;
  channels: string[];
  folded: boolean;
}

export interface Community {
  id: string;
  name: string;
  /** What it's for, as its owner wrote it. */
  description?: string;
  color: string;
  /** Where the community's messages are stored. */
  address: string;
  muted: boolean;
  roles: Role[];
  members: Member[];
  /** Your own entry in `members`. */
  me: string;
  channels: Record<string, Channel>;
  /** Channels outside any category, in order. */
  loose: string[];
  categories: Category[];
  /** Its community server can't be reached right now: only the name is known. */
  offline?: boolean;
}

/** Your id in a community's members, whichever account you're signed in as. */
export const ME = "me";

interface CommunitiesState {
  communities: Community[];
  /** Read from their servers at least once (always true in the preview). */
  loaded: boolean;
  /** Who is typing in each channel: identity → when it stops showing (ms). */
  typing: Record<string, Record<string, number>>;
  /** Reads every community from its server. */
  load: () => Promise<void>;
  /** Reads one community again, after a change; drops it if you're no longer in it. */
  reload: (id: string) => Promise<void>;
  /** A community you just created or joined. */
  added: (view: CommunityView) => Promise<Community>;
  setTyping: (channelId: string, identity: string) => void;
  /** The channel on screen, if any: its new messages aren't unread while the window has focus. */
  viewing: string | null;
  setViewing: (channelId: string | null) => void;
  /** A new message from someone else: one more unread (and mention), unless you're reading that channel. */
  received: (communityId: string, channelId: string, mentionsYou: boolean) => void;
  /** The channel you had open in each community, to come back to. */
  lastChannel: Record<string, string>;
  lastCommunity: string | null;
  /** People you sent a friend request to from a community. */
  requested: string[];
  setOrder: (ids: string[]) => void;
  update: (id: string, fn: (c: Community) => Community) => void;
  open: (communityId: string, channelId: string | null) => void;
  readCommunity: (id: string) => void;
  readChannel: (communityId: string, channelId: string) => void;
  setMuted: (id: string, on: boolean) => void;
  setChannelMuted: (communityId: string, channelId: string, on: boolean) => void;
  /** Leaves on its server; throws with words to show when that fails. */
  leave: (id: string) => Promise<void>;
  fold: (communityId: string, categoryId: string) => void;
  /** Move a channel within its list, to another category or into/out of the loose list (`category: null`). */
  moveChannel: (communityId: string, channelId: string, to: Place) => void;
  /** Move a category, with its channels, to a position among the categories. */
  moveCategory: (communityId: string, categoryId: string, index: number) => void;
  addChannel: (communityId: string, channel: { name: string; kind: "text" | "voice"; categoryId: string | null }) => Promise<string>;
  /** Adds a category after the others; returns its id. */
  addCategory: (communityId: string, name: string) => Promise<string>;
  request: (identity: string) => void;
  /** Renames a channel or changes its topic; null leaves it. Throws with words to show. */
  updateChannel: (communityId: string, channelId: string, change: { name?: string; topic?: string }) => Promise<void>;
  deleteChannel: (communityId: string, channelId: string) => Promise<void>;
  renameCategory: (communityId: string, categoryId: string, name: string) => Promise<void>;
  /** Deletes a category; its channels move above the categories. */
  deleteCategory: (communityId: string, categoryId: string) => Promise<void>;
  /** The owner changes the community's name or description. */
  updateCommunity: (communityId: string, change: { name?: string; description?: string }) => Promise<void>;
  /** Removes someone, and with `ban` stops them joining again. */
  removeMember: (communityId: string, memberId: string, ban: boolean) => Promise<void>;
}

export const useCommunities = create<CommunitiesState>((set, get) => ({
  communities: LIVE ? [] : sampleCommunities(),
  loaded: !LIVE,
  typing: {},
  load: async () => {
    if (!LIVE) return;
    const [views, who] = await Promise.all([api.listCommunities(), people()]);
    set((s) => ({
      loaded: true,
      // Keep the order you arranged them in; new ones go at the end.
      communities: views
        .map((v) => fromView(v, who, s.communities.find((c) => c.id === v.id)))
        .sort((a, b) => order(s.communities, a.id) - order(s.communities, b.id)),
    }));
  },
  reload: async (id) => {
    if (!LIVE) return;
    try {
      const [view, who] = await Promise.all([api.getCommunity(id), people()]);
      set((s) => {
        const old = s.communities.find((c) => c.id === id);
        const next = fromView(view, who, old);
        return { communities: old ? s.communities.map((c) => (c.id === id ? next : c)) : [...s.communities, next] };
      });
    } catch {
      // Removed, banned or left on another device.
      const still = await api.listCommunities().catch(() => null);
      if (still && !still.some((v) => v.id === id)) set((s) => ({ communities: s.communities.filter((c) => c.id !== id) }));
    }
  },
  added: async (view) => {
    const community = fromView(view, await people(), get().communities.find((c) => c.id === view.id));
    set((s) => ({ communities: [...s.communities.filter((c) => c.id !== view.id), community] }));
    return community;
  },
  setTyping: (channelId, identity) =>
    set((s) => ({ typing: { ...s.typing, [channelId]: { ...s.typing[channelId], [identity]: Date.now() + TYPING_SHOWS_FOR } } })),
  viewing: null,
  setViewing: (channelId) => set({ viewing: channelId }),
  received: (communityId, channelId, mentionsYou) => {
    if (get().viewing === channelId && document.hasFocus()) return;
    get().update(communityId, (c) => {
      const ch = c.channels[channelId];
      if (!ch) return c;
      return { ...c, channels: { ...c.channels, [channelId]: { ...ch, unread: ch.unread + 1, mentions: ch.mentions + (mentionsYou ? 1 : 0) } } };
    });
  },
  lastChannel: {},
  lastCommunity: null,
  requested: [],
  setOrder: (ids) =>
    set((s) => ({ communities: ids.map((id) => s.communities.find((c) => c.id === id)!).filter(Boolean) })),
  update: (id, fn) => set((s) => ({ communities: s.communities.map((c) => (c.id === id ? fn(c) : c)) })),
  open: (communityId, channelId) => {
    set((s) => ({ lastCommunity: communityId, lastChannel: channelId ? { ...s.lastChannel, [communityId]: channelId } : s.lastChannel }));
    if (channelId) get().readChannel(communityId, channelId);
  },
  readCommunity: (id) =>
    get().update(id, (c) => ({
      ...c,
      channels: Object.fromEntries(Object.entries(c.channels).map(([k, r]) => [k, { ...r, unread: 0, mentions: 0 }])),
    })),
  readChannel: (communityId, channelId) =>
    get().update(communityId, (c) => ({ ...c, channels: { ...c.channels, [channelId]: { ...c.channels[channelId]!, unread: 0, mentions: 0 } } })),
  setMuted: (id, on) => get().update(id, (c) => ({ ...c, muted: on })),
  setChannelMuted: (communityId, channelId, on) =>
    get().update(communityId, (c) => ({ ...c, channels: { ...c.channels, [channelId]: { ...c.channels[channelId]!, muted: on } } })),
  leave: async (id) => {
    if (LIVE) await api.leaveCommunity(id);
    set((s) => ({ communities: s.communities.filter((c) => c.id !== id) }));
  },
  fold: (communityId, categoryId) =>
    get().update(communityId, (c) => ({
      ...c,
      categories: c.categories.map((k) => (k.id === categoryId ? { ...k, folded: !k.folded } : k)),
    })),
  moveChannel: (communityId, channelId, to) => {
    get().update(communityId, (c) => moveChannel(c, channelId, to));
    saveLayout(communityId);
  },
  moveCategory: (communityId, categoryId, index) => {
    get().update(communityId, (c) => moveCategory(c, categoryId, index));
    saveLayout(communityId);
  },
  addChannel: async (communityId, { name, kind, categoryId }) => {
    if (LIVE) {
      const id = await api.createCommunityChannel(communityId, name, kind === "voice", categoryId);
      await get().reload(communityId);
      return id;
    }
    const id = `${communityId}-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "channel"}-${Date.now().toString(36)}`;
    get().update(communityId, (c) => ({
      ...c,
      channels: { ...c.channels, [id]: { id, name, kind, unread: 0, mentions: 0, muted: false, voice: [] } },
      loose: categoryId ? c.loose : [...c.loose, id],
      categories: c.categories.map((k) => (k.id === categoryId ? { ...k, channels: [...k.channels, id] } : k)),
    }));
    return id;
  },
  addCategory: async (communityId, name) => {
    if (LIVE) {
      const id = await api.createCommunityCategory(communityId, name);
      await get().reload(communityId);
      return id;
    }
    const id = `${communityId}-category-${Date.now().toString(36)}`;
    get().update(communityId, (c) => ({ ...c, categories: [...c.categories, { id, name, channels: [], folded: false }] }));
    return id;
  },
  request: (identity) => set((s) => ({ requested: [...new Set([...s.requested, identity])] })),
  updateChannel: async (communityId, channelId, { name, topic }) => {
    if (LIVE) {
      await api.updateCommunityChannel(communityId, channelId, name ?? null, topic ?? null);
      return get().reload(communityId);
    }
    get().update(communityId, (c) => {
      const ch = c.channels[channelId];
      if (!ch) return c;
      return { ...c, channels: { ...c.channels, [channelId]: { ...ch, name: name ?? ch.name, topic: topic === undefined ? ch.topic : topic || undefined } } };
    });
  },
  deleteChannel: async (communityId, channelId) => {
    if (LIVE) {
      await api.deleteCommunityChannel(communityId, channelId);
      return get().reload(communityId);
    }
    get().update(communityId, (c) => {
      const { [channelId]: _gone, ...channels } = c.channels;
      return {
        ...c,
        channels,
        loose: c.loose.filter((id) => id !== channelId),
        categories: c.categories.map((k) => ({ ...k, channels: k.channels.filter((id) => id !== channelId) })),
      };
    });
  },
  renameCategory: async (communityId, categoryId, name) => {
    if (LIVE) {
      await api.renameCommunityCategory(communityId, categoryId, name);
      return get().reload(communityId);
    }
    get().update(communityId, (c) => ({ ...c, categories: c.categories.map((k) => (k.id === categoryId ? { ...k, name: name.trim() } : k)) }));
  },
  deleteCategory: async (communityId, categoryId) => {
    if (LIVE) {
      await api.deleteCommunityCategory(communityId, categoryId);
      return get().reload(communityId);
    }
    get().update(communityId, (c) => {
      const gone = c.categories.find((k) => k.id === categoryId);
      return { ...c, loose: [...c.loose, ...(gone?.channels ?? [])], categories: c.categories.filter((k) => k.id !== categoryId) };
    });
  },
  updateCommunity: async (communityId, { name, description }) => {
    if (LIVE) {
      await api.updateCommunity(communityId, name ?? null, description ?? null);
      return get().reload(communityId);
    }
    get().update(communityId, (c) => ({ ...c, name: name?.trim() || c.name, description: description ?? c.description }));
  },
  removeMember: async (communityId, memberId, ban) => {
    if (LIVE) {
      await api.removeCommunityMember(communityId, memberId, ban);
      return get().reload(communityId);
    }
    get().update(communityId, (c) => ({ ...c, members: c.members.filter((m) => m.id !== memberId) }));
  },
}));

/** How long someone shows as typing after they last said so. */
const TYPING_SHOWS_FOR = 6000;

/** The roles every community server has. Members have none. */
const SERVER_ROLES: Role[] = [
  { id: "owner", name: "Owner", color: "volt", owner: true, manageChannels: true, listed: true },
  { id: "moderator", name: "Moderators", color: "aqua", manageChannels: true, listed: true },
];

/** The same colour for the same key, every time. */
export function colorFor(key: string): string {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length]!;
}

/** Who's looking: your identity and how you look, and your friends by identity: the names members show with. */
export type People = { me: string; myName?: string; myColor?: string; myNameColor?: string | null; friends: Map<string, Contact> };

/** The start of a key, to tell people apart. */
function short(identity: string): string {
  return identity.slice(0, 6);
}

async function people(): Promise<People> {
  const [state, contacts] = await Promise.all([api.getState(), api.listContacts().catch(() => [])]);
  const profile = state.profile;
  return {
    me: profile?.identityId ?? "",
    myName: profile?.name,
    myColor: profile?.color,
    myNameColor: profile?.nameColor,
    friends: new Map(contacts.map((c) => [c.identityId, c])),
  };
}

function order(list: Community[], id: string): number {
  const i = list.findIndex((c) => c.id === id);
  return i < 0 ? Number.MAX_SAFE_INTEGER : i;
}

/**
 * A community as a server sent it, in the app's shape. What only this device
 * knows (muted, folded categories, unread counts) carries over from `old`.
 */
export function fromView(v: CommunityView, who: People, old?: Community): Community {
  if (v.offline && old) return { ...old, name: v.name || old.name, offline: true };
  const members: Member[] = v.members.map((m) => {
    const you = m.identity === who.me;
    const friend = who.friends.get(m.identity);
    return {
      id: you ? ME : m.identity,
      // You and your friends show as you know them; everyone else by the
      // name they shared with the community, or the start of their key
      // until their app shares one.
      name: (you ? who.myName : friend?.name) || m.name.trim() || `Someone (${short(m.identity)})`,
      color: (you ? who.myColor : friend?.color) || colorFor(m.identity),
      nameColor: (you ? who.myNameColor : friend ? friend.nameColor : m.nameColor) || null,
      role: m.role === "owner" || m.role === "moderator" ? m.role : null,
      status: m.online || you ? "online" : "offline",
    };
  });
  // Two people with the same name: the ones who aren't you or a friend get
  // the start of their key, so they can be told apart.
  const seen = new Map<string, number>();
  for (const m of members) seen.set(m.name, (seen.get(m.name) ?? 0) + 1);
  for (const m of members) {
    if ((seen.get(m.name) ?? 0) > 1 && m.id !== ME && !who.friends.has(m.id) && !m.name.startsWith("Someone (")) {
      m.name = `${m.name} (${short(m.id)})`;
    }
  }
  const channels: Record<string, Channel> = {};
  for (const ch of v.channels) {
    const was = old?.channels[ch.id];
    channels[ch.id] = {
      id: ch.id,
      name: ch.name,
      kind: ch.kind === "voice" ? "voice" : "text",
      topic: ch.topic || undefined,
      unread: was?.unread ?? 0,
      mentions: was?.mentions ?? 0,
      muted: was?.muted ?? false,
      voice: v.voice.filter((p) => p.channel === ch.id && p.identity !== who.me).map((p) => p.identity),
      voiceMuted: v.voice.filter((p) => p.channel === ch.id && p.muted).map((p) => p.identity),
    };
  }
  return {
    id: v.id,
    name: v.name,
    description: v.description || undefined,
    color: old?.color ?? colorFor(v.id),
    address: v.server,
    muted: old?.muted ?? false,
    roles: SERVER_ROLES,
    members,
    me: ME,
    channels,
    loose: v.loose,
    categories: v.categories.map((k) => ({
      id: k.id,
      name: k.name,
      channels: k.channels,
      folded: old?.categories.find((o) => o.id === k.id)?.folded ?? false,
    })),
    offline: v.offline,
  };
}

/** Sends a community's channel order to its server; reads it back if that fails. */
function saveLayout(communityId: string) {
  if (!LIVE) return;
  const c = useCommunities.getState().communities.find((x) => x.id === communityId);
  if (!c) return;
  api
    .setCommunityLayout(c.id, c.loose, c.categories.map((k) => [k.id, k.channels]))
    .catch((e) => {
      alert(errorMessage(e));
      void useCommunities.getState().reload(communityId);
    });
}

/** The role with this id. */
export function roleOf(c: Community, member: Member): Role | null {
  return c.roles.find((r) => r.id === member.role) ?? null;
}

/** Whether you may remove (and ban) this member: owners anyone but themselves, moderators members. */
export function canRemove(c: Community, member: Member): boolean {
  const me = c.members.find((m) => m.id === c.me);
  if (!me || member.id === c.me || member.role === "owner") return false;
  return me.role === "owner" || (me.role === "moderator" && member.role === null);
}

/** Whether you may add and move channels here. */
export function canManageChannels(c: Community): boolean {
  const me = c.members.find((m) => m.id === c.me);
  return !!me && !!roleOf(c, me)?.manageChannels;
}

/** Channels to show for a community in order: outside categories, then each category's. */
export function allChannels(c: Community): Channel[] {
  return [...c.loose, ...c.categories.flatMap((k) => k.channels)].map((id) => c.channels[id]!).filter(Boolean);
}

/** The text channel to open first in a community. */
export function firstTextChannel(c: Community): string | null {
  return allChannels(c).find((r) => r.kind === "text")?.id ?? allChannels(c)[0]?.id ?? null;
}

/** Whether anything in the community is unread (not counting muted channels). */
export function hasUnread(c: Community): boolean {
  return !c.muted && allChannels(c).some((r) => !r.muted && r.unread > 0);
}

export function mentionCount(c: Community): number {
  return c.muted ? 0 : allChannels(c).reduce((n, r) => n + (r.muted ? 0 : r.mentions), 0);
}

/** A person from any of your communities, by id: for profile cards. */
export function findMember(identity: string): { member: Member; community: Community } | null {
  for (const community of useCommunities.getState().communities) {
    const member = community.members.find((m) => m.id === identity);
    if (member) return { member, community };
  }
  return null;
}

/** A member as a person: what profile cards, search and the composer's @ list take. */
export function memberContact(m: Member, meIdentity?: string): Contact {
  return {
    identityId: m.id === ME ? (meIdentity ?? m.id) : m.id,
    name: m.name,
    color: m.color,
    avatar: null,
    about: m.about ?? null,
    status: null,
    banner: null,
    nameColor: m.nameColor ?? null,
    safetyCode: "",
    presence: m.status,
    addedAt: 0,
    // People you only know from a community aren't friends.
    friend: false,
    blocked: false,
    ignored: false,
    keyChangedAt: null,
    otherKeyChangeAt: null,
    friendsInCommon: [],
  };
}

/** The channel (and its community) with this id, for the call bar and the live pill. */
export function findChannel(channelId: string): { community: Community; channel: Channel } | null {
  for (const community of useCommunities.getState().communities) {
    const channel = community.channels[channelId];
    if (channel) return { community, channel };
  }
  return null;
}

/**
 * Whether a channel message's text @-mentions you: for messages from apps
 * that don't send a list of who they mention (the core checks the list).
 * Looks for your name, or the start of your key that people who aren't
 * your friends see you by (see `fromView`).
 */
export function mentionsYou(text: string, community: Community, myIdentity: string | undefined): boolean {
  const me = community.members.find((m) => m.id === community.me);
  const said = text.toLowerCase();
  if (me?.name && said.includes(`@${me.name.toLowerCase()}`)) return true;
  return !!myIdentity && said.includes(`@someone (${myIdentity.slice(0, 6).toLowerCase()})`);
}
