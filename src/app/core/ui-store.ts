import { create } from "zustand";

type DialogName = "addFriend" | "newGroup" | "addPeople" | "createCommunity" | "joinCommunity" | "findCommunity" | "launcher" | "recovery" | "clearHistory" | "mute" | "wallpaper" | "endGroup" | null;

interface Jump {
  chatId: string;
  id: string;
  sentAt: number;
  /** From a message link: say so if the message isn't there any more. */
  link?: boolean;
  /** One of its pictures to open. */
  fileId?: string | null;
}

interface UiState {
  dialog: DialogName;
  /** The chat a dialog acts on, e.g. which group to add people to. */
  dialogChatId: string | null;
  inspectorOpen: boolean;
  /** The chat you had open last, to come back to from Settings. */
  lastChatId: string | null;
  setLastChat: (id: string | null) => void;
  /** Where you were before Settings (a path with its hash), to go back to. */
  beforeSettings: string | null;
  setBeforeSettings: (href: string) => void;
  /** A part of the chat's details to bring into view when they open. */
  inspectorFocus: "pins" | null;
  showPins: () => void;
  clearInspectorFocus: () => void;
  /** A message to show in its chat (from search or a message link): the chat opens there. */
  jump: Jump | null;
  jumpTo: (j: Jump | null) => void;
  open: (d: Exclude<DialogName, null>, chatId?: string) => void;
  close: () => void;
  /** A selfchat link opened from outside the app, waiting in the dialog or page it's for. */
  linkOpened: string | null;
  setLinkOpened: (link: string | null) => void;
  toggleInspector: () => void;
  /** Asks the open chat to start searching (the Mac's Edit › Find). Counts up on each ask. */
  findAsked: number;
  findInChat: () => void;
  /** On a phone: Friends is open over the chat list. */
  friendsOpen: boolean;
  setFriendsOpen: (on: boolean) => void;
  /** Asks the open chat to scroll to its newest message (View › Jump to latest). Counts up on each ask. */
  latestAsked: number;
  jumpToLatest: () => void;
  /** In a community: the members panel beside the channel, and the channels slide-over in a narrow window. */
  membersOpen: boolean;
  toggleMembers: () => void;
  channelsOpen: boolean;
  setChannelsOpen: (on: boolean) => void;
  /** The profile card that's open: whose, and what was clicked to open it. */
  profile: { identity: string; anchor: DOMRect; at: number; communityId?: string } | null;
  openProfile: (identity: string, anchor: DOMRect, communityId?: string) => void;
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
  beforeSettings: null,
  setBeforeSettings: (beforeSettings) => set({ beforeSettings }),
  showPins: () => set({ inspectorOpen: true, inspectorFocus: "pins" }),
  clearInspectorFocus: () => set({ inspectorFocus: null }),
  jump: null,
  jumpTo: (jump) => set({ jump }),
  open: (dialog, chatId) => set({ dialog, dialogChatId: chatId ?? null }),
  close: () => set({ dialog: null, dialogChatId: null }),
  linkOpened: null,
  setLinkOpened: (linkOpened) => set({ linkOpened }),
  toggleInspector: () => set((s) => ({ inspectorOpen: !s.inspectorOpen })),
  findAsked: 0,
  findInChat: () => set((s) => ({ findAsked: s.findAsked + 1 })),
  friendsOpen: false,
  setFriendsOpen: (friendsOpen) => set({ friendsOpen }),
  latestAsked: 0,
  jumpToLatest: () => set((s) => ({ latestAsked: s.latestAsked + 1 })),
  membersOpen: true,
  toggleMembers: () => set((s) => ({ membersOpen: !s.membersOpen })),
  channelsOpen: false,
  setChannelsOpen: (channelsOpen) => set({ channelsOpen }),
  profile: null,
  openProfile: (identity, anchor, communityId) => set({ profile: { identity, anchor, communityId, at: Date.now() } }),
  closeProfile: () => set({ profile: null }),
}));
