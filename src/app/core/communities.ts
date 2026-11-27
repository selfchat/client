/**
 * Communities in the app: your communities, their channels, categories, roles
 * and members. Until communities run on a community server, the browser
 * preview fills this from sample data (`mock-communities.ts`) and the
 * desktop app starts with none.
 */
import { create } from "zustand";
import { moveCategory, moveChannel, type Place } from "../lib/channel-order";
import { api, type Contact } from "./api";
import { sampleCommunities } from "./mock-communities";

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
}

/** Your id in a community's members, whichever account you're signed in as. */
export const ME = "me";

interface CommunitiesState {
  communities: Community[];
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
  leave: (id: string) => void;
  fold: (communityId: string, categoryId: string) => void;
  /** Move a channel within its list, to another category or into/out of the loose list (`category: null`). */
  moveChannel: (communityId: string, channelId: string, to: Place) => void;
  /** Move a category, with its channels, to a position among the categories. */
  moveCategory: (communityId: string, categoryId: string, index: number) => void;
  addChannel: (communityId: string, channel: { name: string; kind: "text" | "voice"; categoryId: string | null }) => string;
  request: (identity: string) => void;
}

export const useCommunities = create<CommunitiesState>((set, get) => ({
  communities: api.kind === "preview" ? sampleCommunities() : [],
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
  leave: (id) => set((s) => ({ communities: s.communities.filter((c) => c.id !== id) })),
  fold: (communityId, categoryId) =>
    get().update(communityId, (c) => ({
      ...c,
      categories: c.categories.map((k) => (k.id === categoryId ? { ...k, folded: !k.folded } : k)),
    })),
  moveChannel: (communityId, channelId, to) => get().update(communityId, (c) => moveChannel(c, channelId, to)),
  moveCategory: (communityId, categoryId, index) => get().update(communityId, (c) => moveCategory(c, categoryId, index)),
  addChannel: (communityId, { name, kind, categoryId }) => {
    const id = `${communityId}-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "channel"}-${Date.now().toString(36)}`;
    get().update(communityId, (c) => ({
      ...c,
      channels: { ...c.channels, [id]: { id, name, kind, unread: 0, mentions: 0, muted: false, voice: [] } },
      loose: categoryId ? c.loose : [...c.loose, id],
      categories: c.categories.map((k) => (k.id === categoryId ? { ...k, channels: [...k.channels, id] } : k)),
    }));
    return id;
  },
  request: (identity) => set((s) => ({ requested: [...new Set([...s.requested, identity])] })),
}));

/** The role with this id. */
export function roleOf(c: Community, member: Member): Role | null {
  return c.roles.find((r) => r.id === member.role) ?? null;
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
    nameColor: null,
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
