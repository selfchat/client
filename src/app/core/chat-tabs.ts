import { create } from "zustand";

export const useNewTab = create<{ open: boolean; setOpen: (open: boolean) => void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

export const chatPath = (id: string) => "/direct/" + encodeURIComponent(id);
export const channelPath = (id: string, channel: string) => "/communities/" + encodeURIComponent(id) + "/" + encodeURIComponent(channel);

declare module "@tanstack/react-router" {
  interface HistoryState {
    newChatTab?: boolean;
  }
}
