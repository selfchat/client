/**
 * What you can do with a chat from the chat list's right-click menu or the
 * chat's own menu: mark it read or unread, close it, clear its history, and
 * in a direct chat ignore or block the other person.
 */
import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Ban, Bell, BellOff, CheckCheck, Eraser, Eye, EyeOff, LogOut, MailOpen, Palette, Trash2, X } from "@selfchat/ui/icons";
import { Button, Dialog, toast } from "@selfchat/ui";
import { api, errorMessage, type ChatSummary } from "../core/api";
import { qk, useChats, useMarkRead, useMarkUnread } from "../core/queries";
import { useUi } from "../core/ui-store";
import { usePeopleActions, type MenuItem } from "./people";

/** The chat's menu items. `active` is true for the chat that's open. */
export function useChatItems() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const markRead = useMarkRead();
  const markUnread = useMarkUnread();
  const open = useUi((s) => s.open);
  const people = usePeopleActions();
  /** Ignore and Block for the other person in a direct chat. */
  const personEnd = (chat: ChatSummary): MenuItem[] => {
    const them = chat.kind === "direct" ? chat.members[0] : undefined;
    if (!them || them.blocked) return [];
    return [
      them.ignored
        ? { label: `Stop ignoring ${them.name}`, icon: <Eye />, run: () => void people.ignore(them, false) }
        : { label: `Ignore ${them.name}`, icon: <EyeOff />, run: () => void people.ignore(them, true) },
      { label: `Block ${them.name}`, icon: <Ban />, run: () => void people.block(them), danger: true },
    ];
  };
  return (chat: ChatSummary, active: boolean): MenuItem[] => [
    chat.unread > 0
      ? { label: "Mark as read", icon: <CheckCheck />, run: () => markRead.mutate(chat.id) }
      : {
          label: "Mark as unread",
          icon: <MailOpen />,
          run: () => {
            // An open chat would read itself again at once.
            if (active) void navigate({ to: "/direct" });
            markUnread.mutate({ chatId: chat.id });
          },
        },
    chat.mutedUntil
      ? {
          label: "Unmute",
          icon: <Bell />,
          run: () =>
            void api
              .muteChat(chat.id, null)
              .catch((e) => alert(errorMessage(e)))
              .finally(() => void qc.invalidateQueries({ queryKey: qk.chats })),
        }
      : { label: "Mute…", icon: <BellOff />, run: () => open("mute", chat.id) },
    { label: "Wallpaper…", icon: <Palette />, run: () => open("wallpaper", chat.id) },
    {
      label: "Close chat",
      icon: <X />,
      run: () => {
        if (active) void navigate({ to: "/direct" });
        void api
          .closeChat(chat.id, true)
          .catch((e) => alert(errorMessage(e)))
          .finally(() => void qc.invalidateQueries({ queryKey: qk.chats }));
      },
    },
    { label: "Clear chat history", icon: <Eraser />, run: () => open("clearHistory", chat.id), danger: true },
    ...groupEndItems(chat, () => open("endGroup", chat.id)),
    ...personEnd(chat),
  ];
}

/** Leave, delete or remove a group, as far as you may. */
export function groupEnd(chat: ChatSummary): { label: string; title: string; button: string; description: string } | null {
  if (chat.kind !== "group") return null;
  if (chat.left) {
    return {
      label: "Remove from list",
      title: "Remove this group?",
      button: "Remove",
      description: `You're no longer in ${chat.title}. Removes it and its messages and files from this device and your other devices.`,
    };
  }
  if (chat.rights.deleteGroup) {
    return {
      label: "Delete group",
      title: `Delete ${chat.title}?`,
      button: "Delete group",
      description: "Deletes the group and all its messages and files for everyone in it, on all their devices. This can't be undone.",
    };
  }
  return {
    label: "Leave group",
    title: `Leave ${chat.title}?`,
    button: "Leave group",
    description: "The others see you left. It's removed from all your devices, with its messages and files. To come back, someone has to add you again.",
  };
}

function groupEndItems(chat: ChatSummary, run: () => void): MenuItem[] {
  const end = groupEnd(chat);
  if (!end) return [];
  const items: MenuItem[] = [{ label: `${end.label}…`, icon: end.label === "Leave group" ? <LogOut /> : <Trash2 />, run, danger: true }];
  return items;
}

/** Asks before leaving a group, deleting it for everyone, or removing one you're no longer in. */
export function EndGroupDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const chatId = useUi((s) => s.dialogChatId);
  const chat = useChats().data?.find((c) => c.id === chatId);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Keep the words while the dialog closes after the group is gone.
  const [shown, setShown] = useState<ReturnType<typeof groupEnd>>(null);
  const end = chat ? groupEnd(chat) : null;
  if (end && end.title !== shown?.title) setShown(end);
  const words = end ?? shown;
  const run = async () => {
    if (!chat || !end) return;
    if (!chat.left && chat.rights.deleteGroup) {
      // Deleting carries on in the background: the dialog closes and the
      // group leaves the list at once, and a toast says how it went.
      onClose();
      void navigate({ to: "/direct" });
      deleteInBackground(qc, chat);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (chat.left) await api.forgetGroup(chat.id);
      else await api.leaveGroup(chat.id);
      void navigate({ to: "/direct" });
      void qc.invalidateQueries({ queryKey: qk.chats });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title={words?.title} description={words?.description} className="max-w-md">
      {error && <p className="text-[12.5px] text-danger">{error}</p>}
      <div className="mt-2 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="danger" onClick={() => void run()} disabled={busy || !end}>
          {words?.button ?? "Remove"}
        </Button>
      </div>
    </Dialog>
  );
}

/** Deletes a group for everyone, with a toast for how it's going, and Try again if it fails. */
function deleteInBackground(qc: ReturnType<typeof useQueryClient>, chat: ChatSummary) {
  const id = `delete-group-${chat.id}`;
  const name = chat.title;
  toast({ id, text: `Deleting ${name}…`, kind: "busy" });
  qc.setQueryData<ChatSummary[]>(qk.chats, (list) => list?.filter((c) => c.id !== chat.id));
  api
    .deleteGroup(chat.id)
    .then(() => toast({ id, text: `${name} deleted`, kind: "done" }))
    .catch((e) =>
      toast({ id, text: `Couldn't delete ${name}: ${errorMessage(e)}`, kind: "error", action: { label: "Try again", run: () => deleteInBackground(qc, chat) } }),
    )
    .finally(() => void qc.invalidateQueries({ queryKey: qk.chats }));
}

/** "Until I unmute it": the year 9999 (MUTED_FOREVER in the core). */
export const MUTED_FOREVER = 253_402_300_799_000;

const HOUR = 60 * 60 * 1000;
const MUTE_FOR = [
  { label: "For 1 hour", ms: HOUR },
  { label: "For 8 hours", ms: 8 * HOUR },
  { label: "For a week", ms: 7 * 24 * HOUR },
  { label: "Until I unmute it", ms: null },
] as const;

/** When a muted chat's mute ends, in words. */
export function mutedText(until: number): string {
  if (until >= MUTED_FOREVER) return "Muted";
  const d = new Date(until);
  const today = new Date().toDateString() === d.toDateString();
  return `Muted until ${today ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}`;
}

/** Picks how long to mute a chat for. */
export function MuteDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const chatId = useUi((s) => s.dialogChatId);
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const mute = async (ms: number | null) => {
    if (!chatId) return;
    try {
      await api.muteChat(chatId, ms === null ? MUTED_FOREVER : Date.now() + ms);
      void qc.invalidateQueries({ queryKey: qk.chats });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Mute this chat"
      description="No notifications or sounds for new messages, unless someone @-mentions you."
      className="max-w-sm"
    >
      <div className="flex flex-col gap-1">
        {MUTE_FOR.map((m) => (
          <button
            key={m.label}
            type="button"
            onClick={() => void mute(m.ms)}
            className="rounded-lg px-3 py-2 text-left text-[13.5px] hover:bg-hover"
          >
            {m.label}
          </button>
        ))}
      </div>
      {error && <p className="mt-2 text-[12.5px] text-danger">{error}</p>}
    </Dialog>
  );
}

const AGES = [
  { label: "Everything", days: null },
  { label: "Older than a week", days: 7 },
  { label: "Older than a month", days: 30 },
  { label: "Older than a year", days: 365 },
] as const;

/** Asks before clearing a chat's history, and how far back. */
export function ClearHistoryDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const chatId = useUi((s) => s.dialogChatId);
  const chat = useChats().data?.find((c) => c.id === chatId);
  const qc = useQueryClient();
  const [age, setAge] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = chat?.kind === "group" ? chat.title : (chat?.members[0]?.name ?? chat?.title ?? "them");
  const clear = async () => {
    if (!chat) return;
    setBusy(true);
    setError(null);
    try {
      await api.clearChat(chat.id, age === null ? null : Date.now() - age * 24 * 60 * 60 * 1000);
      void qc.invalidateQueries({ queryKey: qk.messages(chat.id) });
      void qc.invalidateQueries({ queryKey: qk.chats });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Clear chat history?"
      description={`Deletes messages and files in your chat with ${name} from this device and your other devices. ${
        chat?.kind === "group" ? "The others keep" : `${name} keeps`
      } their copy. This can't be undone.`}
    >
      <div role="radiogroup" aria-label="Which messages" className="flex flex-col gap-1">
        {AGES.map((a) => (
          <label key={a.label} className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-[13.5px] hover:bg-hover">
            <input
              type="radio"
              name="age"
              checked={age === a.days}
              onChange={() => setAge(a.days)}
              className="accent-[var(--color-volt)]"
            />
            {a.label}
          </label>
        ))}
      </div>
      {error && <p className="mt-2 text-[12.5px] text-danger">{error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="danger" onClick={() => void clear()} disabled={busy || !chat}>
          Clear history
        </Button>
      </div>
    </Dialog>
  );
}
