import { create } from "zustand";

type DialogName = "addFriend" | "newGroup" | "addPeople" | "createSpace" | "launcher" | "recovery" | "clearHistory" | "mute" | null;

interface UiState {
  dialog: DialogName;
  /** The chat a dialog acts on, e.g. which group to add people to. */
  dialogChatId: string | null;
  inspectorOpen: boolean;
  open: (d: Exclude<DialogName, null>, chatId?: string) => void;
  close: () => void;
  toggleInspector: () => void;
}

export const useUi = create<UiState>((set) => ({
  dialog: null,
  dialogChatId: null,
  inspectorOpen: true,
  open: (dialog, chatId) => set({ dialog, dialogChatId: chatId ?? null }),
  close: () => set({ dialog: null, dialogChatId: null }),
  toggleInspector: () => set((s) => ({ inspectorOpen: !s.inspectorOpen })),
}));
