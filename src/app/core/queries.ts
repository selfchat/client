import { useEffect, useMemo } from "react";
import { useMutation, useQueries, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { sameMessages } from "../lib/same-messages";
import { playSound } from "./sounds";
import { useCommunities } from "./communities";
import { api, type AppState, type ChatSummary, type GroupGrant, type MailboxDetails, type Message, type SendOptions, type Settings, type UserStatus, type Wallpaper } from "./api";

export const qk = {
  state: ["state"] as const,
  chats: ["chats"] as const,
  contacts: ["contacts"] as const,
  messages: (chatId: string) => ["messages", chatId] as const,
  friendLink: ["friend-link"] as const,
  check: ["connection-check"] as const,
  words: ["recovery-words"] as const,
  wallpapers: ["wallpapers"] as const,
};

export const stateQuery = { queryKey: qk.state, queryFn: () => api.getState() };

export function useAppState() {
  return useQuery(stateQuery);
}

export function useProfile() {
  return useAppState().data?.profile ?? null;
}

export function useChats() {
  return useQuery({ queryKey: qk.chats, queryFn: () => api.listChats() });
}

const PAGE = 200;
/** The most messages the core gives at once; asking for more would look like the start of the chat. */
const MOST = 500;

/**
 * How much of each chat's history is loaded: the newest page, more after
 * scrolling back, or back to a message you jumped to. Kept outside the
 * query so every refresh loads the same amount.
 */
const history = new Map<string, { count: number; since: number | null; more: boolean }>();

async function loadHistory(chatId: string): Promise<Message[]> {
  let out: Message[] = [];
  let before: number | null = null;
  for (;;) {
    // Looked up each time: you may scroll back while this is loading.
    const want = history.get(chatId) ?? { count: PAGE, since: null, more: true };
    const enough = out.length >= want.count && (want.since === null || (before !== null && before <= want.since));
    if (enough) {
      history.set(chatId, { ...want, more: true });
      return out;
    }
    const limit = Math.min(MOST, Math.max(PAGE, want.count - out.length));
    const page = await api.listMessages(chatId, before, limit);
    out = [...page, ...out];
    if (page.length < limit) {
      history.set(chatId, { ...(history.get(chatId) ?? want), more: false });
      return out;
    }
    before = page[0]!.sentAt;
  }
}

export function useMessages(chatId: string) {
  return useQuery({
    queryKey: qk.messages(chatId),
    queryFn: () => loadHistory(chatId),
    structuralSharing: (old, now) => sameMessages(old as Message[] | undefined, now as Message[]),
  });
}

/** Whether a chat has older messages than the ones loaded. */
export function hasOlder(chatId: string): boolean {
  return history.get(chatId)?.more ?? false;
}

/** Loads another page of older messages, or back to `since` (ms) when given. */
export function useLoadOlder(chatId: string) {
  const qc = useQueryClient();
  return async (since?: number) => {
    const key = qk.messages(chatId);
    for (;;) {
      const oldest = qc.getQueryData<Message[]>(key)?.[0]?.sentAt;
      if (oldest === undefined || !hasOlder(chatId) || (since !== undefined && oldest <= since)) return;
      // Only the page that's missing: reading everything again gets slow in a long chat.
      const page = await api.listMessages(chatId, oldest, PAGE);
      const was = history.get(chatId);
      const now = qc.getQueryData<Message[]>(key) ?? [];
      // The list starts somewhere else now (you left the chat, or a new
      // message moved it along): this page wouldn't join up with it.
      if (!was || now[0]?.sentAt !== oldest) {
        if (since === undefined) return;
        continue;
      }
      const have = new Set(now.map((m) => m.id));
      const list = [...page.filter((m) => !have.has(m.id)), ...now];
      // Before the list shows them, so a refresh from here on reads as far back.
      history.set(chatId, { ...was, count: Math.max(was.count, list.length), more: page.length === PAGE });
      qc.setQueryData<Message[]>(key, list);
      if (since === undefined) return;
    }
  };
}

/** Marks a chat unread from a message on, or from its newest message from someone else. */
export function useMarkUnread() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ chatId, messageId }: { chatId: string; messageId?: string }) => api.markUnread(chatId, messageId ?? null),
    onSettled: () => void qc.invalidateQueries({ queryKey: qk.chats }),
  });
}

/** The people you've blocked. */
export function useBlocked() {
  return useQuery({ queryKey: ["blocked"], queryFn: () => api.blockedPeople() });
}

/** The people you've ignored. */
export function useIgnored() {
  return useQuery({ queryKey: ["ignored"], queryFn: () => api.ignoredPeople() });
}

/** Sends a message that wasn't sent again. */
export function useResend(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.resendMessage(id),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: qk.messages(chatId) });
      void qc.invalidateQueries({ queryKey: qk.chats });
    },
  });
}

/** A chat's pinned messages, newest pin first. */
export function usePinned(chatId: string) {
  return useQuery({ queryKey: ["pinned", chatId], queryFn: () => api.pinnedMessages(chatId) });
}

/** Pins or unpins a message, and refreshes the chat. */
export function usePinMessage(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, on }: { id: string; on: boolean }) => api.pinMessage(id, on),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["pinned", chatId] });
      void qc.invalidateQueries({ queryKey: qk.messages(chatId) });
    },
  });
}

export function useFriendLink() {
  return useQuery({ queryKey: qk.friendLink, queryFn: () => api.friendLink(), staleTime: 60_000 });
}

/** "Reset my link", then shows the new one everywhere. */
export function useResetFriendLink() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.resetFriendLink(),
    onSuccess: (links) => qc.setQueryData(qk.friendLink, links),
  });
}

export function useConnectionCheck() {
  return useQuery({ queryKey: qk.check, queryFn: () => api.connectionCheck() });
}

export function useRecoveryWords(enabled: boolean) {
  return useQuery({ queryKey: qk.words, queryFn: () => api.recoveryWords(), enabled, staleTime: Infinity, gcTime: 0 });
}

export interface Outgoing {
  body: string;
  options?: SendOptions;
}

/**
 * A sent message keeps the key it had while it was still on its way, so
 * the list doesn't swap one row for another (which made it jump).
 */
const sentKeys = new Map<string, string>();
export function messageKey(id: string) {
  return sentKeys.get(id) ?? id;
}

export function useSendMessage(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ body, options }: Outgoing) => api.sendMessage(chatId, body, options),
    // Show the message the instant it's sent; the core confirms a moment later.
    onMutate: ({ body, options }: Outgoing) => {
      const old = qc.getQueryData<Message[]>(qk.messages(chatId)) ?? [];
      const reply = options?.replyTo ? old.find((m) => m.id === options.replyTo) : undefined;
      const temp: Message = {
        id: `local-${crypto.randomUUID()}`,
        chatId,
        // Your own id, so it groups with your messages above as the real one will.
        authorId: qc.getQueryData<AppState>(qk.state)?.profile?.identityId ?? "",
        mine: true,
        body: body.trim(),
        sentAt: Date.now(),
        status: "waiting",
        replyTo: reply ? { id: reply.id, authorId: reply.authorId, snippet: reply.body.slice(0, 140) } : null,
        mentions: options?.mentions ?? [],
        attachments: (options?.files ?? []).map((f, i) => ({
          id: `local-${i}`,
          name: f.name ?? f.path?.split(/[\\/]/).pop() ?? "file",
          mime: f.mime ?? "application/octet-stream",
          size: 0,
          width: f.width,
          height: f.height,
          ready: false,
          fetching: true,
          progress: 0,
          thumb: f.thumb ?? null,
        })),
        embed: null,
        forwarded: false,
        editedAt: null,
        reactions: [],
        pinned: false,
        deleted: false,
        call: null,
        media: "show",
      };
      qc.setQueryData<Message[]>(qk.messages(chatId), (old) => [...(old ?? []), temp]);
      return { tempId: temp.id };
    },
    onSuccess: (msg, _body, ctx) => {
      void playSound("sent");
      if (ctx?.tempId) sentKeys.set(msg.id, ctx.tempId);
      qc.setQueryData<Message[]>(qk.messages(chatId), (old) => {
        const rest = (old ?? []).filter((m) => m.id !== ctx?.tempId && m.id !== msg.id);
        return [...rest, msg].sort((a, b) => a.sentAt - b.sentAt);
      });
      qc.setQueryData<ChatSummary[]>(qk.chats, (old) =>
        old
          ?.map((c) => (c.id === chatId ? { ...c, lastMessage: msg } : c))
          .sort((a, b) => (b.lastMessage?.sentAt ?? 0) - (a.lastMessage?.sentAt ?? 0)),
      );
    },
    onError: (_e, _body, ctx) => {
      qc.setQueryData<Message[]>(qk.messages(chatId), (old) => old?.filter((m) => m.id !== ctx?.tempId));
    },
  });
}

export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (chatId: string) => api.markRead(chatId),
    onSuccess: (_, chatId) =>
      qc.setQueryData<ChatSummary[]>(qk.chats, (old) => old?.map((c) => (c.id === chatId ? { ...c, unread: 0 } : c))),
  });
}

export function useAddFriend() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (link: string) => api.addFriend(link),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.chats });
      qc.invalidateQueries({ queryKey: qk.contacts });
    },
  });
}

/**
 * Settings saves, one after another: two changes made quickly reach the app
 * in the order they were made, so the second (which includes the first)
 * always wins.
 */
let settingsWrites: Promise<unknown> = Promise.resolve();
const SAVE_SETTINGS = ["saveSettings"];

export function useUpdateSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: SAVE_SETTINGS,
    mutationFn: (s: Settings) => {
      const write = settingsWrites.then(() => api.updateSettings(s));
      settingsWrites = write.catch(() => {});
      return write;
    },
    onMutate: async (s) => {
      // A refresh already on its way would bring back the old settings.
      await qc.cancelQueries({ queryKey: qk.state });
      qc.setQueryData(qk.state, (old: Awaited<ReturnType<typeof api.getState>> | undefined) => old && { ...old, settings: s });
    },
    onSettled: () => {
      // Refresh once the last save is in, not between two: that would
      // flip a switch back for a moment.
      if (qc.isMutating({ mutationKey: SAVE_SETTINGS }) > 1) return;
      qc.invalidateQueries({ queryKey: qk.state });
      qc.invalidateQueries({ queryKey: qk.check });
      qc.invalidateQueries({ queryKey: ["gifStatus"] });
    },
  });
}

export function useUpdateProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ name, color }: { name: string; color: string }) => api.updateProfile(name, color),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.state });
      qc.invalidateQueries({ queryKey: qk.friendLink });
    },
  });
}

export function useConfirmRecoverySaved() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.confirmRecoverySaved(),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.state }),
  });
}

export function useContacts() {
  return useQuery({ queryKey: qk.contacts, queryFn: () => api.listContacts() });
}

export function useNetworkStatus() {
  return useQuery({ queryKey: ["network"], queryFn: () => api.networkStatus(), refetchInterval: 30_000 });
}

/**
 * How messages reach the others in a chat: directly or through a relay.
 * Checked every 15 seconds, and every 2 while a new connection is still
 * finding its direct way, so "Direct" shows as soon as it's direct.
 */
export function useChatPath(chatId: string) {
  return useQuery({
    queryKey: ["chat-path", chatId],
    queryFn: () => api.chatPath(chatId),
    refetchInterval: (q) => (q.state.data?.settling ? 2_000 : 15_000),
  });
}

/** Forgets how far back a chat was scrolled, so leaving it lets go of the older messages loaded. */
export function forgetHistory(qc: QueryClient, chatId: string) {
  const list = qc.getQueryData<Message[]>(qk.messages(chatId));
  const long = !!list && list.length > PAGE;
  // The rows go too: coming back would show them, then take them away.
  if (long) qc.setQueryData<Message[]>(qk.messages(chatId), list.slice(-PAGE));
  history.set(chatId, { count: PAGE, since: null, more: long || hasOlder(chatId) });
}

/**
 * Listens for changes pushed by the core and refreshes exactly what changed,
 * so new messages and status changes show the moment they happen.
 */
export function useCoreEvents() {
  const qc = useQueryClient();
  useEffect(() => {
    // Lists many events touch (the chat list, friends) are refreshed once
    // for a burst of events, not once each: friends' statuses arriving
    // together, or messages coming in, would otherwise reload them dozens
    // of times.
    const soon = new Map<string, readonly unknown[]>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = (queryKey: readonly unknown[]) => {
      soon.set(JSON.stringify(queryKey), queryKey);
      timer ??= setTimeout(() => {
        timer = undefined;
        const keys = [...soon.values()];
        soon.clear();
        keys.forEach((queryKey) => void qc.invalidateQueries({ queryKey }));
      }, 150);
    };
    const off = api.onEvent((e) => {
      if (e.kind === "signedOut") {
        qc.clear();
        window.location.replace("/welcome");
        return;
      }
      if (e.kind === "messages") {
        void qc.invalidateQueries({ queryKey: qk.messages(e.chatId) });
        later(["pinned", e.chatId]);
        later(["message-info"]);
        later(qk.chats);
      } else if (e.kind === "chats") {
        later(qk.chats);
        later(qk.contacts);
        later(["blocked"]);
      } else if (e.kind === "profile") {
        void qc.invalidateQueries({ queryKey: qk.state });
        void qc.invalidateQueries({ queryKey: qk.wallpapers });
      } else if (e.kind === "typing") {
        void qc.invalidateQueries({ queryKey: ["typing", e.chatId] });
        void qc.invalidateQueries({ queryKey: ["typing-any"] });
      } else if (e.kind === "call") {
        void qc.invalidateQueries({ queryKey: ["call"] });
      } else if (e.kind === "devices") {
        void qc.invalidateQueries({ queryKey: ["devices"] });
      } else if (e.kind === "recovery") {
        void qc.invalidateQueries({ queryKey: ["friend-recovery"] });
        void qc.invalidateQueries({ queryKey: ["held-shares"] });
      } else if (e.kind === "backups") {
        void qc.invalidateQueries({ queryKey: ["backup-storages"] });
      } else if (e.kind === "gifFavorites") {
        void qc.invalidateQueries({ queryKey: ["gifFavorites"] });
      } else if (e.kind === "filesLeft") {
        void qc.invalidateQueries({ queryKey: ["files-left"] });
      } else if (e.kind === "community") {
        // A channel's messages changed, or the community itself did.
        if (e.channel) void qc.invalidateQueries({ queryKey: ["community-messages", e.channel] });
        else {
          void useCommunities.getState().reload(e.communityId);
          // Reports arrive this way too.
          void qc.invalidateQueries({ queryKey: ["community-reports", e.communityId] });
        }
      } else if (e.kind === "communityTyping") {
        if (e.identity !== qc.getQueryData<AppState>(qk.state)?.profile?.identityId) useCommunities.getState().setTyping(e.channel, e.identity);
      } else if (e.kind === "communityTalking") {
        useCommunities.getState().setTalking(e.channel, e.talking);
      } else if (e.kind === "network") {
        later(["network"]);
        later(["mailbox-servers"]);
        later(["gifStatus"]);
        later(qk.check);
        later(["mailbox-offers"]);
        later(["chat-path"]);
      }
    });
    // Your communities, from their servers.
    useCommunities
      .getState()
      .load()
      .catch(() => useCommunities.setState({ loaded: true, loadFailed: true }));
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [qc]);
}

function useChatMutation<A>(fn: (a: A) => Promise<ChatSummary>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.chats });
      void qc.invalidateQueries({ queryKey: qk.contacts });
    },
  });
}

export const useCreateGroup = () =>
  useChatMutation(({ title, members }: { title: string; members: string[] }) => api.createGroupChat(title, members));
export const useAddToGroup = () =>
  useChatMutation(({ chatId, identity }: { chatId: string; identity: string }) => api.addToGroup(chatId, identity));
export const useRemoveFromGroup = () =>
  useChatMutation(({ chatId, identity }: { chatId: string; identity: string }) => api.removeFromGroup(chatId, identity));
export const useRenameGroup = () =>
  useChatMutation(({ chatId, title }: { chatId: string; title: string }) => api.renameGroup(chatId, title));

export function useMailboxes() {
  return useQuery({ queryKey: ["mailbox-servers"], queryFn: () => api.listMailboxes(), refetchInterval: 30_000 });
}

/**
 * How often to ask a mailbox again. Right after starting, a connection
 * often goes through a relay for a moment before it finds the direct way
 * (a server on your own network): ask every 2 seconds while it's through
 * a relay, for the first half minute, so "Direct" shows as soon as it is.
 */
function mailboxRefetch(every: number) {
  return (q: { state: { data?: MailboxDetails; dataUpdateCount: number } }) =>
    q.state.data?.connection && !q.state.data.connection.direct && q.state.dataUpdateCount < 15 ? 2_000 : every;
}

/** One mailbox: how it's reached and what it holds. Asked of the mailbox itself, so only while it's online. */
export function useMailboxDetails(id: string, enabled = true) {
  return useQuery({ queryKey: ["mailbox-details", id], queryFn: () => api.mailboxDetails(id), refetchInterval: mailboxRefetch(15_000), enabled });
}

/** How each of your mailboxes is reached, for the overview. Offline ones aren't asked. */
export function useMailboxesConnections(nodes: { id: string; online: boolean }[]) {
  return useQueries({
    queries: nodes.map((n) => ({
      queryKey: ["mailbox-details", n.id],
      queryFn: () => api.mailboxDetails(n.id),
      refetchInterval: mailboxRefetch(30_000),
      staleTime: 1_000,
      enabled: n.online,
    })),
  });
}

/** Names one of your mailboxes (empty clears it); every device of yours sees it. */
export function useRenameMailbox(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (next: string) => api.renameMailbox(id, next || null),
    onSuccess: (nodes) => qc.setQueryData(["mailbox-servers"], nodes),
  });
}

export function usePairMailboxServer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (link: string) => api.pairMailboxServer(link),
    onSuccess: (nodes) => {
      qc.setQueryData(["mailbox-servers"], nodes);
      void qc.invalidateQueries({ queryKey: qk.check });
    },
  });
}

/** Whether selfchat's own mailbox server can be offered. */
export function useSelfchatMailboxAvailable() {
  return useQuery({ queryKey: ["selfchat-mailbox"], queryFn: () => api.selfchatMailboxAvailable(), staleTime: Infinity });
}

export function useJoinSelfchatMailbox() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.joinSelfchatMailbox(),
    onSuccess: (nodes) => {
      qc.setQueryData(["mailbox-servers"], nodes);
      void qc.invalidateQueries({ queryKey: qk.check });
    },
  });
}

export function useRemoveMailbox() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.removeMailbox(id),
    onSuccess: (nodes) => {
      qc.setQueryData(["mailbox-servers"], nodes);
      void qc.invalidateQueries({ queryKey: qk.check });
    },
  });
}

export function useSetStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ status, until }: { status: UserStatus; until: number | null }) => api.setStatus(status, until),
    onSuccess: (settings) =>
      qc.setQueryData(qk.state, (old: Awaited<ReturnType<typeof api.getState>> | undefined) => old && { ...old, settings }),
  });
}

// Your devices --------------------------------------------------------------------

/** How many files in messages are still on their way to this device. */
export function useFilesLeft() {
  return useQuery({ queryKey: ["files-left"], queryFn: () => api.filesLeft(), refetchInterval: 30_000 });
}

export function useDevices() {
  return useQuery({ queryKey: ["devices"], queryFn: () => api.listDevices(), refetchInterval: 60_000 });
}

export function useAddDevice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => api.addDevice(code),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["devices"] });
      void qc.invalidateQueries({ queryKey: qk.chats });
    },
  });
}

export function useRemoveDevice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.removeDevice(id),
    onSuccess: (devices) => qc.setQueryData(["devices"], devices),
  });
}

/** Renames one of your devices, on all of them. */
export function useRenameDevice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => api.renameDevice(id, name),
    onSuccess: (devices) => qc.setQueryData(["devices"], devices),
  });
}

export function useSetMailbox() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (on: boolean) => api.setMailbox(on),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.state });
      void qc.invalidateQueries({ queryKey: ["mailbox-servers"] });
      void qc.invalidateQueries({ queryKey: qk.check });
    },
  });
}

// Typing ------------------------------------------------------------------------------

/** Who's typing in a chat. Rechecks every couple of seconds while anyone is, so it clears on its own. */
export function useTyping(chatId: string) {
  return useQuery({
    queryKey: ["typing", chatId],
    queryFn: () => api.typingIn(chatId),
    refetchInterval: (q) => ((q.state.data?.length ?? 0) > 0 ? 2000 : false),
  });
}

export function useSetAvatar() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (avatar: string | null) => api.setAvatar(avatar),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.state }),
  });
}

export function useSetBanner() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (banner: string | null) => api.setBanner(banner),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.state }),
  });
}

/** The wallpaper of a chat, or of the home screen ("home"). */
export function useWallpaper(place: string): Wallpaper | null {
  const all = useQuery({ queryKey: qk.wallpapers, queryFn: () => api.wallpapers() }).data;
  return all?.find((w) => w.place === place)?.wallpaper ?? null;
}

export function useSetWallpaper() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ place, wallpaper }: { place: string; wallpaper: Wallpaper | null }) => api.setWallpaper(place, wallpaper),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.wallpapers }),
  });
}

export function useSetNameColor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (color: string | null) => api.setNameColor(color),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.state }),
  });
}

export function useSetGroupGrant() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ chatId, grant }: { chatId: string; grant: GroupGrant }) => api.setGroupGrant(chatId, grant),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.chats }),
  });
}

/** Hands a group to another member, who becomes its owner. */
export function useTransferGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ chatId, identity }: { chatId: string; identity: string }) => api.transferGroup(chatId, identity),
    onSuccess: () => void qc.invalidateQueries({ queryKey: qk.chats }),
  });
}

/** The call on this device right now, if any. Kept fresh by `call` events. */
export function useCall() {
  return useQuery({ queryKey: ["call"], queryFn: () => api.currentCall() });
}

/** Your microphone and sound, in a call or between calls. Kept fresh by `call` events. */
export function useCallSwitches() {
  return useQuery({ queryKey: ["call", "switches"], queryFn: () => api.callSwitches() });
}

/** Pictures shared with this device, indexed once for each community view. */
export function useContactPictures() {
  const { data } = useContacts();
  return useMemo(() => new Map(data?.map((c) => [c.identityId, c.avatar])), [data]);
}
