/**
 * Communities in the app: your communities, their channels, categories, roles
 * and members. The desktop app reads them from their community servers and
 * keeps them up to date from the core's events; the browser preview fills
 * this from sample data (`mock-communities.ts`).
 */
import { create } from "zustand";
import { isTauri } from "@tauri-apps/api/core";
import { moveCategory, moveChannel, placeOf, type Place } from "../lib/channel-order";
import { AVATAR_COLORS, api, type Contact } from "./api";
import type { CommunityServerCan, CommunityView, GameActivity, OutgoingFile, PictureKind } from "./bindings";
import { roleColorFrom, roleHex, type RoleColor } from "../lib/role-colors";
import {
  ALL_PERMISSIONS,
  EVERYONE,
  permissionsFor,
  privateChannelRules,
  rankOf,
  type At,
  type OverrideTarget,
  type Permission,
  type PermissionOverride,
} from "../lib/permissions";
import { errorMessage } from "./errors";
import { inFront } from "../lib/in-front";
import { isMuted, prefsOf, useCommunityPrefs } from "../lib/community-prefs";
import { sampleCommunities } from "./mock-communities";

/** Real communities, on community servers (not the preview's samples). */
// The same rule as `api` in api.ts, worked out here rather than read from
// `api`: api.ts loads the preview's samples, which load this file, so `api`
// isn't ready yet while this file starts.
export const LIVE = isTauri() && import.meta.env.VITE_SELFCHAT_DEMO !== "1";

export interface Role {
  id: string;
  name: string;
  color: RoleColor | null;
  /** The person who made the community: shown as a role, but not one the server keeps. */
  owner?: boolean;
  /** The role every member has. */
  everyone?: boolean;
  /** Its place: a higher number is above. */
  position: number;
  /** What it lets people do. */
  permissions: Permission[];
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
  /** Their highest role ("owner" for the owner). */
  role: string | null;
  /** Every role they have, besides everyone. */
  roles: string[];
  /** The community's owner. */
  owner?: boolean;
  /** Where they stand: you only manage people below you. */
  rank: number;
  /** The colour their highest coloured role gives their name. */
  roleColor: RoleColor | null;
  status: MemberStatus;
  /** They're on a phone, and not at a computer. */
  phone?: boolean;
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
  voiceDeafened?: string[];
  /** When this device first saw the voice channel occupied. */
  occupiedSince?: number;
  /** Of those (and you), whose microphone a moderator turned off. */
  voiceSilenced?: string[];
  /** A voice channel's most people at once; none for any number. */
  voiceLimit?: number;
  slowModeSeconds?: number;
  voiceKbps?: number;
  /** It follows its category's permissions instead of its own. */
  followsCategory: boolean;
  /** Its own permissions per role or member. */
  overrides: PermissionOverride[];
  /** What you may do in it. */
  can: Permission[];
}

export interface Category {
  id: string;
  name: string;
  channels: string[];
  folded: boolean;
  /** Its permissions per role or member, for the channels that follow it. */
  overrides: PermissionOverride[];
  /** What you may do in it. */
  can: Permission[];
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
  /** Why its server turned this device away, in its words (with `offline`). */
  refused?: string;
  /** What you may do in the community as a whole. */
  can: Permission[];
  /** The games members are playing, by identity: yours under your own. */
  playing: Partial<Record<string, GameActivity>>;
  /** The community's own emoji, written `:name:`. */
  emoji: CommunityEmoji[];
  /** Its server can search its messages, and keep emoji of its own. */
  canSearch: boolean;
  canHaveEmoji: boolean;
  /** Its picture and banner, as addresses for <img>. */
  picture?: string | null;
  banner?: string | null;
  /** What else its server can do: an older one can't, so it isn't offered. */
  serverCan: CommunityServerCan;
}

/** One of a community's own emoji: `file` is its picture, fetched like a file in a message. */
export interface CommunityEmoji {
  id: string;
  name: string;
  file: string;
}

/** Your id in a community's members, whichever account you're signed in as. */
export const ME = "me";

interface CommunitiesState {
  communities: Community[];
  /** Read from their servers at least once (always true in the preview). */
  loaded: boolean;
  loadFailed: boolean;
  /** Who is typing in each channel: identity → when it stops showing (ms). */
  typing: Record<string, Record<string, number>>;
  /** Who is talking in each voice channel, as its server says, by identity. */
  talking: Record<string, string[]>;
  /** Reads every community from its server. */
  load: () => Promise<void>;
  /** Reads one community again, after a change; drops it if you're no longer in it. */
  reload: (id: string) => Promise<void>;
  /** A community you just created or joined. */
  added: (view: CommunityView) => Promise<Community>;
  setTyping: (channelId: string, identity: string) => void;
  setTalking: (channelId: string, identities: string[]) => void;
  /** The channel on screen, if any: its new messages aren't unread while the window has focus. */
  viewing: string | null;
  setViewing: (channelId: string | null) => void;
  /** A new message from someone else: one more unread (and mention), unless you're reading that channel. */
  received: (communityId: string, channelId: string, mentionsYou: boolean) => void;
  /** The channel you had open in each community, to come back to. */
  lastChannel: Record<string, string>;
  lastCommunity: string | null;
  /** People you sent a friend request to from a community. */
  update: (id: string, fn: (c: Community) => Community) => void;
  open: (communityId: string, channelId: string | null) => void;
  readCommunity: (id: string) => void;
  readChannel: (communityId: string, channelId: string) => void;
  /** Mutes or unmutes on this device; `forMs` ends the mute by itself. */
  setMuted: (id: string, on: boolean, forMs?: number | null) => void;
  setChannelMuted: (communityId: string, channelId: string, on: boolean) => void;
  /** Leaves on its server; throws with words to show when that fails. */
  leave: (id: string) => Promise<void>;
  fold: (communityId: string, categoryId: string) => void;
  /** Move a channel within its list, to another category or into/out of the loose list (`category: null`). */
  moveChannel: (communityId: string, channelId: string, to: Place) => void;
  /** Move a category, with its channels, to a position among the categories. */
  moveCategory: (communityId: string, categoryId: string, index: number) => void;
  addChannel: (communityId: string, channel: { name: string; kind: "text" | "voice"; categoryId: string | null; roles?: string[] }) => Promise<string>;
  /** Adds a category after the others; returns its id. */
  addCategory: (communityId: string, name: string) => Promise<string>;
  /** Renames a channel, changes its topic or a voice channel's limit (0 for none); left-out fields stay. Throws with words to show. */
  updateChannel: (communityId: string, channelId: string, change: { name?: string; topic?: string; voiceLimit?: number; slowModeSeconds?: number; voiceKbps?: number }) => Promise<void>;
  deleteChannel: (communityId: string, channelId: string) => Promise<void>;
  /** A new channel like this one, just below it: its name, kind, topic, limits and permissions, without its messages. Returns its id. */
  cloneChannel: (communityId: string, channelId: string) => Promise<string>;
  renameCategory: (communityId: string, categoryId: string, name: string) => Promise<void>;
  /** Deletes a category; its channels move above the categories. */
  deleteCategory: (communityId: string, categoryId: string, channels?: string[]) => Promise<void>;
  /** The owner changes the community's name or description. */
  updateCommunity: (communityId: string, change: { name?: string; description?: string }) => Promise<void>;
  /** Gives the community a picture or banner (a data URL), or takes it away (null). */
  setPicture: (communityId: string, kind: PictureKind, picture: string | null) => Promise<void>;
  /** Deletes it for everyone in it; the owner only. */
  deleteCommunity: (communityId: string) => Promise<void>;
  /** Removes someone, and with `ban` stops them joining again. */
  removeMember: (communityId: string, memberId: string, ban: boolean) => Promise<void>;
  /** Makes a role just above everyone; returns its id. */
  createRole: (communityId: string, role: { name: string; color: RoleColor | null; permissions: Permission[] }) => Promise<string>;
  /** Changes a role; left-out fields stay. */
  updateRole: (communityId: string, roleId: string, change: { name?: string; color?: RoleColor | null; listed?: boolean; permissions?: Permission[] }) => Promise<void>;
  deleteRole: (communityId: string, roleId: string) => Promise<void>;
  /** Adds an emoji of the community's own: a picture (PNG, GIF or WebP) and a name written `:name:`. */
  addEmoji: (communityId: string, name: string, picture: OutgoingFile) => Promise<void>;
  renameEmoji: (communityId: string, emojiId: string, name: string) => Promise<void>;
  removeEmoji: (communityId: string, emojiId: string) => Promise<void>;
  /** Puts the roles in this order, highest first, without everyone. */
  setRoleOrder: (communityId: string, roleIds: string[]) => Promise<void>;
  /** Gives someone exactly these roles. */
  setMemberRoles: (communityId: string, memberId: string, roleIds: string[]) => Promise<void>;
  /** What a role or member may do differently in a channel or category; empty lists remove it. */
  setOverride: (communityId: string, placeId: string, who: OverrideTarget, allow: Permission[], deny: Permission[]) => Promise<void>;
  /** A channel follows its category's permissions again, or keeps its own. */
  followCategory: (communityId: string, channelId: string, on: boolean) => Promise<void>;
  /** A moderator turns someone's microphone off in voice, or lets them turn it on again. */
  muteInVoice: (communityId: string, memberId: string, muted: boolean) => Promise<void>;
  /** A moderator moves someone to another voice channel. */
  moveInVoice: (communityId: string, memberId: string, channelId: string) => Promise<void>;
  /** A moderator takes someone out of their voice channel. */
  disconnectFromVoice: (communityId: string, memberId: string) => Promise<void>;
}

// Leaving invalidates outstanding reads. A later join on another device
// can read this community again without restarting the app.
const reads = new Map<string, number>();
const readTicket = (id: string) => {
  const n = (reads.get(id) ?? 0) + 1;
  reads.set(id, n);
  return () => reads.get(id) === n;
};

export const useCommunities = create<CommunitiesState>((set, get) => ({
  // The preview's samples arrive just after start: see the end of this file.
  communities: [],
  loaded: !LIVE,
  loadFailed: false,
  typing: {},
  talking: {},
  load: async () => {
    if (!LIVE) return;
    const before = get().communities;
    // The slowest server holds up the whole list. One read again meanwhile
    // is newer than its place in it, which may still say it's offline.
    const at = new Map(reads);
    const newer = (id: string) => reads.get(id) !== at.get(id);
    const [views, who] = await Promise.all([api.listCommunities(), people()]);
    set((s) => ({
      loaded: true,
      loadFailed: false,
      // Keep the order you arranged them in; new ones go at the end.
      // A reply from another device can arrive while the servers are loading.
      communities: views
        .filter((v) => !before.some((c) => c.id === v.id) || s.communities.some((c) => c.id === v.id))
        .map((v) => {
          const now = s.communities.find((c) => c.id === v.id);
          return now && newer(v.id) ? now : fromView(v, who, now);
        })
        .concat(s.communities.filter((c) => !before.includes(c) && !views.some((v) => v.id === c.id)))
        .sort((a, b) => order(s.communities, a.id) - order(s.communities, b.id)),
    }));
  },
  reload: async (id) => {
    if (!LIVE) return;
    const newest = readTicket(id);
    try {
      const [view, who] = await Promise.all([api.getCommunity(id), people()]);
      if (!newest()) return;
      set((s) => {
        const old = s.communities.find((c) => c.id === id);
        const next = fromView(view, who, old);
        return { communities: old ? s.communities.map((c) => (c.id === id ? next : c)) : [...s.communities, next] };
      });
    } catch {
      // Removed, banned or left on another device.
      const still = await api.listCommunities().catch(() => null);
      if (newest() && still) {
        const view = still.find((v) => v.id === id);
        if (view) {
          const who = await people().catch(() => null);
          if (!who) return;
          if (newest())
            set((s) => {
              const old = s.communities.find((c) => c.id === id);
              const next = fromView(view, who, old);
              return { communities: old ? s.communities.map((c) => (c.id === id ? next : c)) : [...s.communities, next] };
            });
        } else set((s) => ({ communities: s.communities.filter((c) => c.id !== id) }));
      }
    }
  },
  added: async (view) => {
    readTicket(view.id);
    const community = fromView(view, await people(), get().communities.find((c) => c.id === view.id));
    set((s) => ({ communities: [...s.communities.filter((c) => c.id !== view.id), community] }));
    return community;
  },
  setTyping: (channelId, identity) =>
    set((s) => ({ typing: { ...s.typing, [channelId]: { ...s.typing[channelId], [identity]: Date.now() + TYPING_SHOWS_FOR } } })),
  setTalking: (channelId, identities) => {
    clearTimeout(talkingEnds.get(channelId));
    talkingEnds.delete(channelId);
    set((s) => {
      const { [channelId]: _, ...talking } = s.talking;
      return { talking: identities.length ? { ...talking, [channelId]: identities } : talking };
    });
    if (identities.length) talkingEnds.set(channelId, setTimeout(() => get().setTalking(channelId, []), TALKING_SHOWS_FOR));
  },
  viewing: null,
  setViewing: (channelId) => set({ viewing: channelId }),
  received: (communityId, channelId, mentionsYou) => {
    if (get().viewing === channelId && inFront()) return;
    get().update(communityId, (c) => {
      const ch = c.channels[channelId];
      if (!ch) return c;
      return { ...c, channels: { ...c.channels, [channelId]: { ...ch, unread: ch.unread + 1, mentions: ch.mentions + (mentionsYou ? 1 : 0) } } };
    });
  },
  lastChannel: {},
  lastCommunity: null,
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
  setMuted: (id, on, forMs = null) => {
    const until = on ? (forMs ? Date.now() + forMs : true) : undefined;
    useCommunityPrefs.getState().set(id, { mutedUntil: until });
    get().update(id, (c) => ({ ...c, muted: on }));
    if (typeof until === "number") unmuteAt(id, until);
  },
  setChannelMuted: (communityId, channelId, on) => {
    useCommunityPrefs.getState().setChannel(communityId, channelId, { muted: on });
    get().update(communityId, (c) => ({ ...c, channels: { ...c.channels, [channelId]: { ...c.channels[channelId]!, muted: on } } }));
  },
  leave: async (id) => {
    if (LIVE) await api.leaveCommunity(id);
    readTicket(id);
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
  addChannel: async (communityId, { name, kind, categoryId, roles }) => {
    if (LIVE) {
      const id = await api.createCommunityChannel(communityId, name, kind === "voice", categoryId, roles ?? null);
      await get().reload(communityId);
      return id;
    }
    const id = `${communityId}-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "channel"}-${Date.now().toString(36)}`;
    get().update(communityId, (c) => recompute({
      ...c,
      channels: { ...c.channels, [id]: { id, name, kind, unread: 0, mentions: 0, muted: false, voice: [], followsCategory: !roles, overrides: roles ? privateChannelRules(roles) : [], can: c.can } },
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
    get().update(communityId, (c) => recompute({ ...c, categories: [...c.categories, { id, name, channels: [], folded: false, overrides: [], can: [] }] }));
    return id;
  },
  updateChannel: async (communityId, channelId, { name, topic, voiceLimit, slowModeSeconds, voiceKbps }) => {
    if (LIVE) {
      try {
        if (slowModeSeconds !== undefined) await api.setCommunityChannelLimit(communityId, channelId, slowModeSeconds, false);
        if (voiceKbps !== undefined) await api.setCommunityChannelLimit(communityId, channelId, voiceKbps, true);
        if (name !== undefined || topic !== undefined || voiceLimit !== undefined) {
          await api.updateCommunityChannel(communityId, channelId, name ?? null, topic ?? null, voiceLimit ?? null);
        }
      } catch (error) {
        await get().reload(communityId);
        throw error;
      }
      return get().reload(communityId);
    }
    get().update(communityId, (c) => {
      const ch = c.channels[channelId];
      if (!ch) return c;
      const limit = voiceLimit === undefined ? ch.voiceLimit : voiceLimit || undefined;
      return { ...c, channels: { ...c.channels, [channelId]: { ...ch, name: name ?? ch.name, topic: topic === undefined ? ch.topic : topic || undefined, voiceLimit: limit, slowModeSeconds: slowModeSeconds ?? ch.slowModeSeconds, voiceKbps: voiceKbps ?? ch.voiceKbps } } };
    });
  },
  cloneChannel: async (communityId, channelId) => {
    const community = () => get().communities.find((c) => c.id === communityId);
    const from = community()?.channels[channelId];
    const at = community() && placeOf(community()!, channelId);
    if (!from || !at) throw new Error("That channel is gone.");
    const id = await get().addChannel(communityId, { name: from.name, kind: from.kind, categoryId: at.category });
    const change: Parameters<CommunitiesState["updateChannel"]>[2] = {};
    if (from.topic) change.topic = from.topic;
    if (from.voiceLimit) change.voiceLimit = from.voiceLimit;
    if (from.slowModeSeconds) change.slowModeSeconds = from.slowModeSeconds;
    if (from.voiceKbps) change.voiceKbps = from.voiceKbps;
    if (Object.keys(change).length) await get().updateChannel(communityId, id, change);
    // Its own permissions, exactly: anything it started with that the original hasn't goes.
    if (!from.followsCategory) {
      await get().followCategory(communityId, id, false);
      const same = (a: PermissionOverride, b: PermissionOverride) => JSON.stringify(a.who) === JSON.stringify(b.who);
      for (const o of community()?.channels[id]?.overrides ?? []) {
        if (!from.overrides.some((f) => same(f, o))) await get().setOverride(communityId, id, o.who, [], []);
      }
      for (const o of from.overrides) await get().setOverride(communityId, id, o.who, o.allow ?? [], o.deny ?? []);
    }
    // Just below the original.
    const now = community() && placeOf(community()!, channelId);
    if (now) get().moveChannel(communityId, id, { category: now.category, index: now.index + 1 });
    return id;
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
  deleteCategory: async (communityId, categoryId, channels) => {
    if (LIVE) {
      await api.deleteCommunityCategory(communityId, categoryId, channels ?? null);
      return get().reload(communityId);
    }
    get().update(communityId, (c) => {
      const gone = c.categories.find((k) => k.id === categoryId);
      if (channels && (!gone || channels.length !== gone.channels.length || gone.channels.some((id) => !channels.includes(id)))) {
        throw new Error("The channel list changed. Review the category before deleting it.");
      }
      const remaining = channels ? Object.fromEntries(Object.entries(c.channels).filter(([id]) => !channels.includes(id))) : c.channels;
      return recompute({ ...c, channels: remaining, loose: channels ? c.loose : [...c.loose, ...(gone?.channels ?? [])], categories: c.categories.filter((k) => k.id !== categoryId) });
    });
  },
  updateCommunity: async (communityId, { name, description }) => {
    if (LIVE) {
      await api.updateCommunity(communityId, name ?? null, description ?? null);
      return get().reload(communityId);
    }
    get().update(communityId, (c) => ({ ...c, name: name?.trim() || c.name, description: description ?? c.description }));
  },
  setPicture: async (communityId, kind, picture) => {
    if (LIVE) {
      if (picture) {
        const [, mime = "", data = ""] = /^data:([^;]+);base64,(.*)$/s.exec(picture) ?? [];
        await api.setCommunityPicture(communityId, kind, { path: null, data, name: kind, mime, width: null, height: null });
      } else await api.removeCommunityPicture(communityId, kind);
      return get().reload(communityId);
    }
    get().update(communityId, (c) => ({ ...c, [kind]: picture }));
  },
  deleteCommunity: async (id) => {
    if (LIVE) await api.deleteCommunity(id);
    readTicket(id);
    set((s) => ({ communities: s.communities.filter((c) => c.id !== id) }));
  },
  removeMember: async (communityId, memberId, ban) => {
    if (LIVE) {
      await api.removeCommunityMember(communityId, memberId, ban);
      return get().reload(communityId);
    }
    get().update(communityId, (c) => ({ ...c, members: c.members.filter((m) => m.id !== memberId) }));
  },
  createRole: async (communityId, { name, color, permissions }) => {
    if (LIVE) {
      const id = await api.createCommunityRole(communityId, name.trim(), color, permissions);
      await get().reload(communityId);
      return id;
    }
    const id = `role-${Date.now().toString(36)}`;
    get().update(communityId, (c) =>
      recompute({
        ...c,
        roles: [
          ...c.roles.map((r) => (r.owner || r.everyone ? r : { ...r, position: r.position + 1 })),
          { id, name: name.trim(), color, position: 1, permissions, listed: false },
        ].sort(byPosition),
      }),
    );
    return id;
  },
  updateRole: async (communityId, roleId, change) => {
    if (LIVE) {
      await api.updateCommunityRole(
        communityId,
        roleId,
        change.name?.trim() ?? null,
        change.color === undefined ? null : (change.color ?? ""),
        change.listed ?? null,
        change.permissions ?? null,
      );
      return get().reload(communityId);
    }
    get().update(communityId, (c) =>
      recompute({
        ...c,
        roles: c.roles.map((r) =>
          r.id === roleId
            ? {
                ...r,
                name: change.name?.trim() || r.name,
                color: change.color === undefined ? r.color : change.color,
                listed: change.listed ?? r.listed,
                permissions: change.permissions ?? r.permissions,
              }
            : r,
        ),
      }),
    );
  },
  deleteRole: async (communityId, roleId) => {
    if (LIVE) {
      await api.deleteCommunityRole(communityId, roleId);
      return get().reload(communityId);
    }
    get().update(communityId, (c) =>
      recompute({
        ...c,
        roles: c.roles.filter((r) => r.id !== roleId),
        members: c.members.map((m) => ({ ...m, roles: m.roles.filter((r) => r !== roleId) })),
      }),
    );
  },
  addEmoji: async (communityId, name, picture) => {
    if (LIVE) {
      await api.addCommunityEmoji(communityId, name, picture);
      return get().reload(communityId);
    }
    // The preview draws a badge for any `demo-emoji-` picture.
    get().update(communityId, (c) => ({ ...c, emoji: [...c.emoji, { id: `${c.id}-emoji-${name}`, name, file: `demo-emoji-${name}` }] }));
  },
  renameEmoji: async (communityId, emojiId, name) => {
    if (LIVE) {
      await api.renameCommunityEmoji(communityId, emojiId, name);
      return get().reload(communityId);
    }
    get().update(communityId, (c) => ({ ...c, emoji: c.emoji.map((e) => (e.id === emojiId ? { ...e, name } : e)) }));
  },
  removeEmoji: async (communityId, emojiId) => {
    if (LIVE) {
      await api.removeCommunityEmoji(communityId, emojiId);
      return get().reload(communityId);
    }
    get().update(communityId, (c) => ({ ...c, emoji: c.emoji.filter((e) => e.id !== emojiId) }));
  },
  setRoleOrder: async (communityId, roleIds) => {
    // Shown at once; read back from the server if it refuses.
    get().update(communityId, (c) =>
      recompute({
        ...c,
        roles: c.roles
          .map((r) => (r.owner || r.everyone || !roleIds.includes(r.id) ? r : { ...r, position: roleIds.length - roleIds.indexOf(r.id) }))
          .sort(byPosition),
      }),
    );
    if (LIVE) {
      try {
        await api.setCommunityRoleOrder(communityId, roleIds);
      } finally {
        await get().reload(communityId);
      }
    }
  },
  setMemberRoles: async (communityId, memberId, roleIds) => {
    if (LIVE) {
      await api.setCommunityMemberRoles(communityId, await identityOf(memberId), roleIds);
      return get().reload(communityId);
    }
    get().update(communityId, (c) => recompute({ ...c, members: c.members.map((m) => (m.id === memberId ? { ...m, roles: roleIds } : m)) }));
  },
  setOverride: async (communityId, placeId, who, allow, deny) => {
    if (LIVE) {
      await api.setCommunityOverride(communityId, placeId, who, allow, deny);
      return get().reload(communityId);
    }
    const next = (list: PermissionOverride[]) => {
      const rest = list.filter((o) => JSON.stringify(o.who) !== JSON.stringify(who));
      return allow.length || deny.length ? [...rest, { who, allow, deny }] : rest;
    };
    get().update(communityId, (c) => {
      const channel = c.channels[placeId];
      if (channel) {
        const category = c.categories.find((k) => k.channels.includes(placeId));
        const start = channel.followsCategory && category ? category.overrides : channel.overrides;
        return recompute({ ...c, channels: { ...c.channels, [placeId]: { ...channel, overrides: next(start), followsCategory: false } } });
      }
      return recompute({ ...c, categories: c.categories.map((k) => (k.id === placeId ? { ...k, overrides: next(k.overrides) } : k)) });
    });
  },
  followCategory: async (communityId, channelId, on) => {
    if (LIVE) {
      await api.followCommunityCategory(communityId, channelId, on);
      return get().reload(communityId);
    }
    get().update(communityId, (c) => {
      const channel = c.channels[channelId];
      if (!channel) return c;
      const category = c.categories.find((k) => k.channels.includes(channelId));
      const overrides = on ? [] : channel.followsCategory ? (category?.overrides ?? []) : channel.overrides;
      return recompute({ ...c, channels: { ...c.channels, [channelId]: { ...channel, overrides, followsCategory: on } } });
    });
  },
  muteInVoice: async (communityId, memberId, muted) => {
    if (LIVE) return api.muteInVoice(communityId, await identityOf(memberId), muted);
    get().update(communityId, (c) => ({
      ...c,
      channels: Object.fromEntries(
        Object.entries(c.channels).map(([id, ch]) => {
          if (!ch.voice.includes(memberId) && memberId !== ME) return [id, ch];
          const rest = (ch.voiceSilenced ?? []).filter((x) => x !== memberId);
          return [id, { ...ch, voiceSilenced: muted ? [...rest, memberId] : rest }];
        }),
      ),
    }));
  },
  moveInVoice: async (communityId, memberId, channelId) => {
    if (LIVE) return api.moveInVoice(communityId, await identityOf(memberId), channelId);
    get().update(communityId, (c) => ({
      ...c,
      channels: Object.fromEntries(
        Object.entries(c.channels).map(([id, ch]) => {
          const rest = ch.voice.filter((x) => x !== memberId);
          return [id, { ...ch, voice: id === channelId ? [...rest, memberId] : rest }];
        }),
      ),
    }));
  },
  disconnectFromVoice: async (communityId, memberId) => {
    if (LIVE) return api.disconnectFromVoice(communityId, await identityOf(memberId));
    get().update(communityId, (c) => ({
      ...c,
      channels: Object.fromEntries(Object.entries(c.channels).map(([id, ch]) => [id, { ...ch, voice: ch.voice.filter((x) => x !== memberId) }])),
    }));
  },
}));

/** Highest first; the owner above every role and everyone last. */
function byPosition(a: Role, b: Role): number {
  return b.position - a.position;
}

/** A member's identity on the server: yours for `ME`. */
async function identityOf(memberId: string): Promise<string> {
  if (memberId !== ME) return memberId;
  return (await api.getState()).profile?.identityId ?? memberId;
}

/** How long someone shows as typing after they last said so. */
const TYPING_SHOWS_FOR = 6000;

/** How long someone shows as talking without word from the server, which repeats it every 3 seconds. */
const TALKING_SHOWS_FOR = 5000;
const talkingEnds = new Map<string, ReturnType<typeof setTimeout>>();

/** The owner, shown at the top of the members panel like a role. */
export const OWNER_ROLE: Role = {
  id: "owner",
  name: "Owner",
  color: "volt",
  owner: true,
  position: Number.MAX_SAFE_INTEGER,
  permissions: ALL_PERMISSIONS,
  listed: true,
};

/** A member's highest role, its colour, and their rank, from their roles. */
function placeIn(m: Pick<Member, "id" | "roles" | "owner">, roles: Role[]): Pick<Member, "role" | "rank" | "roleColor"> {
  if (m.owner) return { role: OWNER_ROLE.id, rank: Number.MAX_SAFE_INTEGER, roleColor: OWNER_ROLE.color };
  const theirs = roles.filter((r) => !r.owner && !r.everyone && m.roles.includes(r.id));
  return {
    role: theirs[0]?.id ?? null,
    rank: rankOf({ identity: m.id, owner: false, roles: m.roles }, roles),
    roleColor: theirs.find((r) => r.color)?.color ?? null,
  };
}

/**
 * What you may do everywhere in a community, and each member's place,
 * worked out here from its roles and overrides: the browser preview's
 * stand-in for what the core sends (the same rules, `lib/permissions.ts`).
 */
export function recompute(c: Community): Community {
  const roles = [...c.roles].sort(byPosition);
  const members = c.members.map((m) => ({ ...m, ...placeIn(m, roles) }));
  const me = members.find((m) => m.id === c.me);
  const who = { identity: c.me, owner: !!me?.owner, roles: me?.roles ?? [] };
  const can = (at: At) => [...permissionsFor(who, roles, at)];
  const channels: Record<string, Channel> = {};
  for (const ch of Object.values(c.channels)) {
    const category = c.categories.find((k) => k.channels.includes(ch.id));
    channels[ch.id] = { ...ch, can: can({ kind: "channel", overrides: ch.overrides, followsCategory: ch.followsCategory, category: category?.overrides ?? null }) };
  }
  return {
    ...c,
    roles,
    members,
    channels,
    categories: c.categories.map((k) => ({ ...k, can: can({ kind: "category", overrides: k.overrides }) })),
    can: can({ kind: "community" }),
  };
}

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
  if (v.offline && old) return { ...old, name: v.name || old.name, offline: true, refused: v.refused ?? undefined };
  const roles: Role[] = [
    OWNER_ROLE,
    ...v.roles.map((r) => ({
      id: r.id,
      name: r.id === EVERYONE ? "everyone" : r.name,
      color: roleColorFrom(r.color),
      everyone: r.id === EVERYONE || undefined,
      position: r.position,
      permissions: r.permissions ?? [],
      listed: r.listed ?? false,
    })),
  ];
  const members: Member[] = v.members.map((m) => {
    const you = m.identity === who.me;
    const friend = who.friends.get(m.identity);
    const owner = m.identity === v.owner || m.role === "owner";
    const place = placeIn({ id: m.identity, roles: m.roles, owner }, roles);
    const roleColor = roleColorFrom(m.roleColor) ?? place.roleColor;
    return {
      id: you ? ME : m.identity,
      // You and your friends show as you know them; everyone else by the
      // name they shared with the community, or the start of their key
      // until their app shares one.
      name: (you ? who.myName : friend?.name) || m.name.trim() || `Someone (${short(m.identity)})`,
      color: (you ? who.myColor : friend?.color) || colorFor(m.identity),
      // A role's colour shows instead of the one people pick themselves.
      nameColor: (roleColor ? roleHex(roleColor) : (you ? who.myNameColor : friend ? friend.nameColor : m.nameColor)) || null,
      roles: m.roles,
      owner,
      role: place.role,
      rank: m.rank,
      roleColor,
      // A server before 0.9 only knows who's connected.
      status: m.presence && m.presence !== "checking" ? m.presence : m.online || you ? "online" : "offline",
      phone: m.onPhone,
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
      muted: was?.muted ?? !!prefsOf(v.id)?.channels?.[ch.id]?.muted,
      voice: v.voice.filter((p) => p.channel === ch.id && p.identity !== who.me).map((p) => p.identity),
      occupiedSince: v.voice.some((p) => p.channel === ch.id) ? was?.occupiedSince ?? Date.now() : undefined,
      voiceDeafened: v.voice.filter((p) => p.channel === ch.id && p.deafened).map((p) => p.identity),
      voiceMuted: v.voice.filter((p) => p.channel === ch.id && p.muted).map((p) => p.identity),
      voiceSilenced: v.voice.filter((p) => p.channel === ch.id && p.mutedByModerator).map((p) => (p.identity === who.me ? ME : p.identity)),
      voiceLimit: ch.voiceLimit ?? undefined,
      slowModeSeconds: ch.slowModeSeconds ?? undefined,
      voiceKbps: ch.voiceKbps ?? undefined,
      followsCategory: ch.followsCategory,
      overrides: ch.overrides,
      can: ch.can,
    };
  }
  return {
    id: v.id,
    name: v.name,
    description: v.description || undefined,
    color: old?.color ?? colorFor(v.id),
    address: v.server,
    muted: old?.muted ?? isMuted(prefsOf(v.id)),
    roles,
    members,
    me: ME,
    channels,
    loose: v.loose,
    categories: v.categories.map((k) => ({
      id: k.id,
      name: k.name,
      channels: k.channels,
      folded: old?.categories.find((o) => o.id === k.id)?.folded ?? false,
      overrides: k.overrides,
      can: k.can,
    })),
    offline: v.offline,
    refused: v.refused ?? undefined,
    can: v.can,
    playing: v.playing,
    emoji: v.emoji,
    canSearch: v.canSearch,
    canHaveEmoji: v.canHaveEmoji,
    picture: v.picture && api.attachmentUrl("community", v.picture),
    banner: v.banner && api.attachmentUrl("community", v.banner),
    serverCan: v.serverCan,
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

/** Whether you may do this in the community, or in one of its channels or categories. */
export function may(c: Community, permission: Permission, placeId?: string): boolean {
  if (!placeId) return c.can.includes(permission);
  const place = c.channels[placeId] ?? c.categories.find((k) => k.id === placeId);
  return !!place?.can.includes(permission);
}

/** Your own entry in the members. */
export function meIn(c: Community): Member | undefined {
  return c.members.find((m) => m.id === c.me);
}

/** Whether this person is below you, so you may remove them or change their roles. */
export function isBelowMe(c: Community, member: Member): boolean {
  const me = meIn(c);
  return !!me && member.id !== c.me && !member.owner && member.rank < me.rank;
}

/** Whether you may remove this member. */
export function canRemove(c: Community, member: Member): boolean {
  return may(c, "removeMembers") && isBelowMe(c, member);
}

/** Whether you may ban this member. */
export function canBan(c: Community, member: Member): boolean {
  return may(c, "banMembers") && isBelowMe(c, member);
}

/** Whether you may add and move channels here. */
export function canManageChannels(c: Community): boolean {
  return may(c, "manageChannels");
}

/** The roles you may change and give: below your own, without everyone (or the owner). */
export function rolesBelowMe(c: Community): Role[] {
  const rank = meIn(c)?.rank ?? 0;
  return c.roles.filter((r) => !r.owner && !r.everyone && r.position < rank);
}

/** The community's roles as the server keeps them: everyone, and the ones people make. */
export function serverRoles(c: Community): Role[] {
  return c.roles.filter((r) => !r.owner);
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

/** A person from any of your communities, by id, the one you're looking at (`first`) before others: for profile cards. */
export function findMember(identity: string, first?: string): { member: Member; community: Community } | null {
  const all = useCommunities.getState().communities;
  for (const community of [...all.filter((c) => c.id === first), ...all]) {
    const member = community.members.find((m) => m.id === identity);
    if (member) return { member, community };
  }
  return null;
}

/** The communities you share with someone, by name. */
export function sharedCommunities(communities: Community[], identity: string): string[] {
  return communities.filter((c) => c.members.some((m) => m.id === identity)).map((c) => c.name);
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
    onPhone: !!m.phone,
    game: null,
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

/** Whether this call is a voice channel in a community, not a call with friends. */
export function inVoiceChannel(call: { id: string; chatId: string }): boolean {
  // The core names them; the preview's are known by their channel.
  return call.id.startsWith("voice:") || findChannel(call.chatId)?.channel.kind === "voice";
}

/** The channel (and its community) with this id, for the corner and the live pill. */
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

// The preview's sample communities, once every file has loaded: the samples
// are built from this file's roles, so they can't be made while it starts.
if (!LIVE) queueMicrotask(() => useCommunities.setState({ communities: sampleCommunities().map((c) => ({ ...c, muted: c.muted || isMuted(prefsOf(c.id)) })) }));

/** Ends a mute for a while when its time is up, if it wasn't changed since. */
function unmuteAt(id: string, until: number) {
  setTimeout(() => {
    if (prefsOf(id)?.mutedUntil === until) useCommunities.getState().setMuted(id, false);
  }, Math.max(0, until - Date.now()));
}

// Mutes for a while that were set before this start still end on time.
for (const [id, p] of Object.entries(useCommunityPrefs.getState().prefs)) {
  if (typeof p.mutedUntil === "number") unmuteAt(id, p.mutedUntil);
}
