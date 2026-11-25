/**
 * Communities in the app: your communities, their rooms, categories, roles
 * and members. Until communities run on a community server, the browser
 * preview fills this from sample data (`mock-communities.ts`) and the
 * desktop app starts with none.
 */
import { create } from "zustand";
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
  /** Can add, move and rename rooms and categories. */
  manageRooms: boolean;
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

export interface Room {
  id: string;
  name: string;
  kind: "text" | "voice";
  topic?: string;
  /** Messages you haven't read. */
  unread: number;
  /** Of those, how many mention you. */
  mentions: number;
  muted: boolean;
  /** Voice rooms: who is in it (not counting you). */
  voice: string[];
}

export interface Category {
  id: string;
  name: string;
  rooms: string[];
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
  rooms: Record<string, Room>;
  /** Rooms outside any category, in order. */
  loose: string[];
  categories: Category[];
}

/** Your id in a community's members, whichever account you're signed in as. */
export const ME = "me";

interface CommunitiesState {
  communities: Community[];
  /** The room you had open in each community, to come back to. */
  lastRoom: Record<string, string>;
  lastCommunity: string | null;
  /** People you sent a friend request to from a community. */
  requested: string[];
  setOrder: (ids: string[]) => void;
  update: (id: string, fn: (c: Community) => Community) => void;
  open: (communityId: string, roomId: string | null) => void;
  readCommunity: (id: string) => void;
  readRoom: (communityId: string, roomId: string) => void;
  setMuted: (id: string, on: boolean) => void;
  setRoomMuted: (communityId: string, roomId: string, on: boolean) => void;
  leave: (id: string) => void;
  fold: (communityId: string, categoryId: string) => void;
  setLoose: (communityId: string, rooms: string[]) => void;
  setCategoryRooms: (communityId: string, categoryId: string, rooms: string[]) => void;
  setCategories: (communityId: string, ids: string[]) => void;
  addRoom: (communityId: string, room: { name: string; kind: "text" | "voice"; categoryId: string | null }) => string;
  request: (identity: string) => void;
}

export const useCommunities = create<CommunitiesState>((set, get) => ({
  communities: api.kind === "preview" ? sampleCommunities() : [],
  lastRoom: {},
  lastCommunity: null,
  requested: [],
  setOrder: (ids) =>
    set((s) => ({ communities: ids.map((id) => s.communities.find((c) => c.id === id)!).filter(Boolean) })),
  update: (id, fn) => set((s) => ({ communities: s.communities.map((c) => (c.id === id ? fn(c) : c)) })),
  open: (communityId, roomId) => {
    set((s) => ({ lastCommunity: communityId, lastRoom: roomId ? { ...s.lastRoom, [communityId]: roomId } : s.lastRoom }));
    if (roomId) get().readRoom(communityId, roomId);
  },
  readCommunity: (id) =>
    get().update(id, (c) => ({
      ...c,
      rooms: Object.fromEntries(Object.entries(c.rooms).map(([k, r]) => [k, { ...r, unread: 0, mentions: 0 }])),
    })),
  readRoom: (communityId, roomId) =>
    get().update(communityId, (c) => ({ ...c, rooms: { ...c.rooms, [roomId]: { ...c.rooms[roomId]!, unread: 0, mentions: 0 } } })),
  setMuted: (id, on) => get().update(id, (c) => ({ ...c, muted: on })),
  setRoomMuted: (communityId, roomId, on) =>
    get().update(communityId, (c) => ({ ...c, rooms: { ...c.rooms, [roomId]: { ...c.rooms[roomId]!, muted: on } } })),
  leave: (id) => set((s) => ({ communities: s.communities.filter((c) => c.id !== id) })),
  fold: (communityId, categoryId) =>
    get().update(communityId, (c) => ({
      ...c,
      categories: c.categories.map((k) => (k.id === categoryId ? { ...k, folded: !k.folded } : k)),
    })),
  setLoose: (communityId, rooms) => get().update(communityId, (c) => ({ ...c, loose: rooms })),
  setCategoryRooms: (communityId, categoryId, rooms) =>
    get().update(communityId, (c) => ({ ...c, categories: c.categories.map((k) => (k.id === categoryId ? { ...k, rooms } : k)) })),
  setCategories: (communityId, ids) =>
    get().update(communityId, (c) => ({ ...c, categories: ids.map((id) => c.categories.find((k) => k.id === id)!).filter(Boolean) })),
  addRoom: (communityId, { name, kind, categoryId }) => {
    const id = `${communityId}-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "room"}-${Date.now().toString(36)}`;
    get().update(communityId, (c) => ({
      ...c,
      rooms: { ...c.rooms, [id]: { id, name, kind, unread: 0, mentions: 0, muted: false, voice: [] } },
      loose: categoryId ? c.loose : [...c.loose, id],
      categories: c.categories.map((k) => (k.id === categoryId ? { ...k, rooms: [...k.rooms, id] } : k)),
    }));
    return id;
  },
  request: (identity) => set((s) => ({ requested: [...new Set([...s.requested, identity])] })),
}));

/** The role with this id. */
export function roleOf(c: Community, member: Member): Role | null {
  return c.roles.find((r) => r.id === member.role) ?? null;
}

/** Whether you may add and move rooms here. */
export function canManageRooms(c: Community): boolean {
  const me = c.members.find((m) => m.id === c.me);
  return !!me && !!roleOf(c, me)?.manageRooms;
}

/** Rooms to show for a community in order: outside categories, then each category's. */
export function allRooms(c: Community): Room[] {
  return [...c.loose, ...c.categories.flatMap((k) => k.rooms)].map((id) => c.rooms[id]!).filter(Boolean);
}

/** The text room to open first in a community. */
export function firstTextRoom(c: Community): string | null {
  return allRooms(c).find((r) => r.kind === "text")?.id ?? allRooms(c)[0]?.id ?? null;
}

/** Whether anything in the community is unread (not counting muted rooms). */
export function hasUnread(c: Community): boolean {
  return !c.muted && allRooms(c).some((r) => !r.muted && r.unread > 0);
}

export function mentionCount(c: Community): number {
  return c.muted ? 0 : allRooms(c).reduce((n, r) => n + (r.muted ? 0 : r.mentions), 0);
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
    safetyCode: "",
    presence: m.status,
    addedAt: 0,
    // People you only know from a community aren't friends.
    friend: false,
    blocked: false,
    ignored: false,
    keyChangedAt: null,
    friendsInCommon: [],
  };
}

/** The room (and its community) with this id, for the call bar and the live pill. */
export function findRoom(roomId: string): { community: Community; room: Room } | null {
  for (const community of useCommunities.getState().communities) {
    const room = community.rooms[roomId];
    if (room) return { community, room };
  }
  return null;
}
