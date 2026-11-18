import { create } from "zustand";

type DialogName = "addFriend" | "createSpace" | "launcher" | "recovery" | null;

interface UiState {
  dialog: DialogName;
  inspectorOpen: boolean;
  open: (d: Exclude<DialogName, null>) => void;
  close: () => void;
  toggleInspector: () => void;
}

export const useUi = create<UiState>((set) => ({
  dialog: null,
  inspectorOpen: true,
  open: (dialog) => set({ dialog }),
  close: () => set({ dialog: null }),
  toggleInspector: () => set((s) => ({ inspectorOpen: !s.inspectorOpen })),
}));
