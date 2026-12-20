/**
 * Channel messages in communities on community servers: read in pages from
 * the server, sent with your own id for each (so a retry never posts twice),
 * and read again when the core says a channel changed.
 */
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { api, errorMessage, type AppState, type Message, type OutgoingFile } from "./api";
import { findChannel } from "./communities";
import { qk } from "./queries";
import { sameMessages } from "../lib/same-messages";
import { playSound } from "./sounds";

export const communityMessagesKey = (channelId: string) => ["community-messages", channelId] as const;

/** Whether each channel has older messages than the ones loaded. */
const older = new Map<string, boolean>();

/** Messages being handed to their server right now, by their `local-` id. */
const sending = new Set<string>();

/** Whether there are older messages to load in a channel. */
export function communityHasOlder(channelId: string): boolean {
  return older.get(channelId) ?? false;
}

/**
 * A channel's messages, oldest first: the newest page, plus any older pages
 * you scrolled back to (reading the newest page again keeps those).
 */
export function useCommunityMessages(communityId: string, channelId: string, enabled = true) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: communityMessagesKey(channelId),
    queryFn: async () => {
      const page = await api.communityMessages(communityId, channelId, null);
      const was = qc.getQueryData<Message[]>(communityMessagesKey(channelId)) ?? [];
      const first = page.messages[0];
      const kept = first ? was.filter((m) => m.sentAt < first.sentAt && !m.id.startsWith("local-")) : [];
      if (!kept.length) older.set(channelId, page.more);
      // Yours that aren't on the server yet: as the core keeps them, and any
      // just sent, unless the server's copy is already here.
      const arrived = (m: Message) => page.messages.some((p) => p.mine && p.body === m.body && p.sentAt >= m.sentAt - 60_000);
      const now = qc.getQueryData<Message[]>(communityMessagesKey(channelId)) ?? [];
      const waiting = page.waiting.filter((m) => !sending.has(m.id) || !arrived(m));
      const fresh = now.filter((m) => sending.has(m.id) && !page.waiting.some((w) => w.id === m.id) && !arrived(m));
      return [...kept, ...page.messages, ...waiting, ...fresh];
    },
    enabled,
    structuralSharing: (old, now) => sameMessages(old as Message[] | undefined, now as Message[]),
  });
}

/** Loads the page before the oldest message loaded, or pages back to `since` (ms) when given. */
export function useLoadOlderCommunity(communityId: string, channelId: string) {
  const qc = useQueryClient();
  return async (since?: number) => {
    // Enough pages to find a search result, never the whole history.
    for (let i = 0; i < 20; i++) {
      const was = qc.getQueryData<Message[]>(communityMessagesKey(channelId)) ?? [];
      const oldest = was.find((m) => !m.id.startsWith("local-"));
      if (!oldest || !communityHasOlder(channelId)) return;
      const page = await api.communityMessages(communityId, channelId, oldest.id);
      older.set(channelId, page.more);
      qc.setQueryData<Message[]>(communityMessagesKey(channelId), (now) => {
        const have = new Set((now ?? []).map((m) => m.id));
        return [...page.messages.filter((m) => !have.has(m.id)), ...(now ?? [])];
      });
      if (since === undefined || (page.messages[0]?.sentAt ?? 0) <= since) return;
    }
  };
}

/** Leaving a channel lets go of the older messages scrolled back to. */
export function forgetCommunityHistory(qc: QueryClient, channelId: string) {
  const list = qc.getQueryData<Message[]>(communityMessagesKey(channelId));
  if (!list || list.length <= KEEP) return;
  qc.setQueryData<Message[]>(communityMessagesKey(channelId), list.slice(-KEEP));
  older.set(channelId, true);
}

/** How many messages stay loaded after you leave a channel: a page (the server sends 100). */
const KEEP = 100;

export interface CommunityOutgoing {
  text: string;
  replyTo: string | null;
  /** Your own id for it, so a retry never posts twice. */
  nonce: string;
  files?: OutgoingFile[];
  /** Identity ids of the people it mentions. */
  mentions?: string[];
}

export function useSendCommunityMessage(communityId: string, channelId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ text, replyTo, nonce, files = [], mentions = [] }: CommunityOutgoing) =>
      api.sendCommunityMessage(communityId, channelId, text, nonce, replyTo, files, mentions),
    // Show it at once, as waiting; the server's copy replaces it.
    onMutate: ({ text, replyTo, nonce, files = [], mentions = [] }) => {
      const old = qc.getQueryData<Message[]>(communityMessagesKey(channelId)) ?? [];
      const reply = replyTo ? old.find((m) => m.id === replyTo) : undefined;
      const temp: Message = {
        id: `local-${nonce}`,
        chatId: channelId,
        authorId: qc.getQueryData<AppState>(qk.state)?.profile?.identityId ?? "",
        mine: true,
        body: text.trim(),
        sentAt: Date.now(),
        status: "waiting",
        replyTo: reply ? { id: reply.id, authorId: reply.authorId, snippet: reply.body.slice(0, 140) } : null,
        mentions,
        // Uploading: shown as on their way until the server's copy comes back.
        attachments: files.map((f, i) => ({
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
      sending.add(temp.id);
      qc.setQueryData<Message[]>(communityMessagesKey(channelId), [...old, temp]);
      return { tempId: temp.id };
    },
    // It comes back as the server's copy, or still waiting for the server.
    onSuccess: (msg, _vars, ctx) => {
      // What's shown already knows more, like the text it replies to.
      if (msg.status === "waiting") return;
      void playSound("sent");
      qc.setQueryData<Message[]>(communityMessagesKey(channelId), (old) =>
        [...(old ?? []).filter((m) => m.id !== ctx?.tempId && m.id !== msg.id), msg].sort((a, b) => a.sentAt - b.sentAt),
      );
    },
    // The server refused it: it stays, to send again or delete.
    onError: (e, _vars, ctx) => {
      void playSound("notSent");
      qc.setQueryData<Message[]>(communityMessagesKey(channelId), (old) =>
        (old ?? []).map((m) => (m.id === ctx?.tempId ? { ...m, status: "failed" as const, attachments: m.attachments.map((f) => ({ ...f, fetching: false })) } : m)),
      );
      alert(`Your message wasn't sent. ${errorMessage(e)}`);
    },
    onSettled: (_msg, _e, _vars, ctx) => {
      if (ctx) sending.delete(ctx.tempId);
      void qc.invalidateQueries({ queryKey: communityMessagesKey(channelId) });
    },
  });
}

/** Your own id for a message that isn't on its server yet, from the one it shows with. */
const nonceOf = (id: string) => id.replace(/^local-/, "");

/** Sends a channel message its server refused again. */
export async function resendCommunityMessage(qc: QueryClient, m: Message) {
  try {
    await api.resendCommunityMessage(m.chatId, nonceOf(m.id));
  } catch (e) {
    alert(`Your message wasn't sent. ${errorMessage(e)}`);
  } finally {
    await qc.invalidateQueries({ queryKey: communityMessagesKey(m.chatId) });
  }
}

/** Deletes a channel message of yours that hasn't reached its server. */
export async function deleteWaitingMessage(qc: QueryClient, communityId: string, m: Message) {
  try {
    await api.deleteWaitingMessage(communityId, m.chatId, nonceOf(m.id));
    qc.setQueryData<Message[]>(communityMessagesKey(m.chatId), (old) => (old ?? []).filter((x) => x.id !== m.id));
  } catch (e) {
    alert(errorMessage(e));
  }
}

/**
 * The community a channel message belongs to, when it's in one: edits,
 * reactions and deletes then go to its community server instead of a chat.
 */
export function communityOfMessage(m: Pick<Message, "chatId">): string | null {
  return api.kind === "tauri" ? (findChannel(m.chatId)?.community.id ?? null) : null;
}

export const communityPinsKey = (channelId: string) => ["community-pins", channelId] as const;

/** A channel's pinned messages, newest pin first. */
export function useCommunityPins(communityId: string, channelId: string, enabled = true) {
  return useQuery({
    queryKey: communityPinsKey(channelId),
    queryFn: () => api.communityPins(communityId, channelId),
    enabled: enabled && api.kind === "tauri",
  });
}

/** Pins or unpins a channel message (owners and moderators), and reads the channel again. */
export function usePinCommunityMessage(communityId: string, channelId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, on }: { id: string; on: boolean }) => api.pinCommunityMessage(communityId, id, on),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: communityPinsKey(channelId) });
      void qc.invalidateQueries({ queryKey: communityMessagesKey(channelId) });
    },
    onError: (e) => alert(`Couldn't change the pin. ${errorMessage(e)}`),
  });
}
