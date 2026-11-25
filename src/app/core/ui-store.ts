import { create } from "zustand";

type DialogName = "addFriend" | "newGroup" | "addPeople" | "createCommunity" | "joinCommunity" | "launcher" | "recovery" | "clearHistory" | "mute" | "endGroup" | null;

interface UiState {
  dialog: DialogName;
  /** The chat a dialog acts on, e.g. which group to add people to. */
  dialogChatId: string | null;
  inspectorOpen: boolean;
  /** The chat you had open last, to come back to from Settings. */
  lastChatId: string | null;
  setLastChat: (id: string | null) => void;
  /** A part of the chat's details to bring into view when they open. */
  inspectorFocus: "pins" | null;
  showPins: () => void;
  clearInspectorFocus: () => void;
  /** A message to show in its chat (from search): the chat opens there. */
  jump: { chatId: string; id: string; sentAt: number } | null;
  jumpTo: (j: { chatId: string; id: string; sentAt: number } | null) => void;
  open: (d: Exclude<DialogName, null>, chatId?: string) => void;
  close: () => void;
  toggleInspector: () => void;
  /** In a community: the members panel beside the channel, and the channels slide-over in a narrow window. */
  membersOpen: boolean;
  toggleMembers: () => void;
  channelsOpen: boolean;
  setChannelsOpen: (on: boolean) => void;
  /** The profile card that's open: whose, and what was clicked to open it. */
  profile: { identity: string; anchor: DOMRect; at: number } | null;
  openProfile: (identity: string, anchor: DOMRect) => void;
  closeProfile: () => void;
}

export const useUi = create<UiState>((set) => ({
  dialog: null,
  dialogChatId: null,
  // Closed until you open it: the chat gets the room.
  inspectorOpen: false,
  inspectorFocus: null,
  lastChatId: null,
  setLastChat: (lastChatId) => set({ lastChatId }),
  showPins: () => set({ inspectorOpen: true, inspectorFocus: "pins" }),
  clearInspectorFocus: () => set({ inspectorFocus: null }),
  jump: null,
  jumpTo: (jump) => set({ jump }),
  open: (dialog, chatId) => set({ dialog, dialogChatId: chatId ?? null }),
  close: () => set({ dialog: null, dialogChatId: null }),
  toggleInspector: () => set((s) => ({ inspectorOpen: !s.inspectorOpen })),
  membersOpen: true,
  toggleMembers: () => set((s) => ({ membersOpen: !s.membersOpen })),
  channelsOpen: false,
  setChannelsOpen: (channelsOpen) => set({ channelsOpen }),
  profile: null,
  openProfile: (identity, anchor) => set({ profile: { identity, anchor, at: Date.now() } }),
  closeProfile: () => set({ profile: null }),
}));
