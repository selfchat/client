import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ChatSummary, type Message, type Settings } from "./api";

export const qk = {
  state: ["state"] as const,
  chats: ["chats"] as const,
  contacts: ["contacts"] as const,
  messages: (chatId: string) => ["messages", chatId] as const,
  friendLink: ["friend-link"] as const,
  check: ["connection-check"] as const,
  words: ["recovery-words"] as const,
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

export function useMessages(chatId: string) {
  return useQuery({ queryKey: qk.messages(chatId), queryFn: () => api.listMessages(chatId, null, 200) });
}

export function useFriendLink() {
  return useQuery({ queryKey: qk.friendLink, queryFn: () => api.friendLink(), staleTime: 60_000 });
}

export function useConnectionCheck() {
  return useQuery({ queryKey: qk.check, queryFn: () => api.connectionCheck() });
}

export function useRecoveryWords(enabled: boolean) {
  return useQuery({ queryKey: qk.words, queryFn: () => api.recoveryWords(), enabled, staleTime: Infinity, gcTime: 0 });
}

export function useSendMessage(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: string) => api.sendMessage(chatId, body),
    onSuccess: (msg) => {
      qc.setQueryData<Message[]>(qk.messages(chatId), (old) => [...(old ?? []), msg]);
      qc.setQueryData<ChatSummary[]>(qk.chats, (old) =>
        old
          ?.map((c) => (c.id === chatId ? { ...c, lastMessage: msg } : c))
          .sort((a, b) => (b.lastMessage?.sentAt ?? 0) - (a.lastMessage?.sentAt ?? 0)),
      );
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

export function useUpdateSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (s: Settings) => api.updateSettings(s),
    onMutate: (s) => qc.setQueryData(qk.state, (old: Awaited<ReturnType<typeof api.getState>> | undefined) => old && { ...old, settings: s }),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: qk.state });
      qc.invalidateQueries({ queryKey: qk.check });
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
