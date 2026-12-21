/** Going to a message from its link, and making links to messages. */
import { useCallback } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@selfchat/ui";
import { messageLink, parseMessageLink, type MessageLink } from "../lib/message-links";
import { api, type ChatSummary, type Message } from "./api";
import { findChannel, useCommunities, type Channel, type Community } from "./communities";
import { qk, useChats } from "./queries";
import { useUi } from "./ui-store";

/** A link to a message, or to one of its files. */
export function linkTo(m: Message, fileId: string | null = null): string {
  return messageLink({ communityId: findChannel(m.chatId)?.community.id ?? null, chatId: m.chatId, messageId: m.id, sentAt: m.sentAt, fileId });
}

export type LinkedPlace = { kind: "chat"; chat: ChatSummary } | { kind: "channel"; community: Community; channel: Channel };

/** Where a message link goes, or null when it's somewhere you aren't. */
export function useLinkedPlace(link: MessageLink | null): LinkedPlace | null {
  const chats = useChats().data;
  const community = useCommunities((s) => s.communities.find((c) => c.id === link?.communityId));
  if (!link) return null;
  if (link.communityId) {
    const channel = community?.channels[link.chatId];
    return community && channel ? { kind: "channel", community, channel } : null;
  }
  const chat = chats?.find((c) => c.id === link.chatId);
  return chat ? { kind: "chat", chat } : null;
}

/** Opens a message link: its chat or channel, at the message (and its picture, if the link is to one). */
export function useOpenMessageLink(): (text: string) => void {
  const navigate = useNavigate();
  const qc = useQueryClient();
  return useCallback(
    (text: string) => {
      void (async () => {
        const link = parseMessageLink(text);
        if (!link) return;
        const { communityId, chatId, messageId: id, sentAt, fileId } = link;
        const known = communityId
          ? useCommunities.getState().communities.some((c) => c.id === communityId && c.channels[chatId])
          : (await qc.ensureQueryData({ queryKey: qk.chats, queryFn: () => api.listChats() }).catch(() => [])).some((c) => c.id === chatId);
        if (!known) {
          toast({ id: "message-link", text: "That message is in a chat you aren't in" });
          return;
        }
        if (communityId) void navigate({ to: "/communities/$communityId/$channelId", params: { communityId, channelId: chatId } });
        else void navigate({ to: "/direct/$chatId", params: { chatId } });
        useUi.getState().jumpTo({ chatId, id, sentAt, link: true, fileId });
      })();
    },
    [navigate, qc],
  );
}
