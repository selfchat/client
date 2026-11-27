/**
 * Channel messages in communities on community servers: read in pages from
 * the server, sent with your own id for each (so a retry never posts twice),
 * and read again when the core says a channel changed.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, errorMessage, type AppState, type Message } from "./api";
import { findChannel } from "./communities";
import { qk } from "./queries";
import { playSound } from "./sounds";

export const communityMessagesKey = (channelId: string) => ["community-messages", channelId] as const;

/** A channel's newest page of messages, oldest first. */
export function useCommunityMessages(communityId: string, channelId: string, enabled = true) {
  return useQuery({
    queryKey: communityMessagesKey(channelId),
    queryFn: async () => (await api.communityMessages(communityId, channelId, null)).messages,
    enabled,
  });
}

export function useSendCommunityMessage(communityId: string, channelId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ text, replyTo, nonce }: { text: string; replyTo: string | null; nonce: string }) =>
      api.sendCommunityMessage(communityId, channelId, text, nonce, replyTo),
    // Show it at once, as waiting; the server's copy replaces it.
    onMutate: ({ text, replyTo, nonce }) => {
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
        mentions: [],
        attachments: [],
        embed: null,
        forwarded: false,
        editedAt: null,
        reactions: [],
        pinned: false,
        deleted: false,
        call: null,
        media: "show",
      };
      qc.setQueryData<Message[]>(communityMessagesKey(channelId), [...old, temp]);
      return { tempId: temp.id };
    },
    onSuccess: (msg, _vars, ctx) => {
      void playSound("sent");
      qc.setQueryData<Message[]>(communityMessagesKey(channelId), (old) =>
        [...(old ?? []).filter((m) => m.id !== ctx?.tempId && m.id !== msg.id), msg].sort((a, b) => a.sentAt - b.sentAt),
      );
    },
    // Not sent. Messages don't wait for the server yet, so say why.
    onError: (e, _vars, ctx) => {
      qc.setQueryData<Message[]>(communityMessagesKey(channelId), (old) => (old ?? []).filter((m) => m.id !== ctx?.tempId));
      alert(`Your message wasn't sent. ${errorMessage(e)}`);
    },
  });
}

/**
 * The community a channel message belongs to, when it's in one: edits,
 * reactions and deletes then go to its community server instead of a chat.
 */
export function communityOfMessage(m: Pick<Message, "chatId">): string | null {
  return api.kind === "tauri" ? (findChannel(m.chatId)?.community.id ?? null) : null;
}
