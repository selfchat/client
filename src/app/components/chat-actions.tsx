/**
 * What you can do with a chat from the chat list's right-click menu or the
 * chat's own menu: mark it read or unread, close it, clear its history.
 */
import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCheck, Eraser, MailOpen, X } from "lucide-react";
import { Button, Dialog } from "@selfchat/ui";
import { api, errorMessage, type ChatSummary } from "../core/api";
import { qk, useChats, useMarkRead, useMarkUnread } from "../core/queries";
import { useUi } from "../core/ui-store";
import type { MenuItem } from "./people";

/** The chat's menu items. `active` is true for the chat that's open. */
export function useChatItems() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const markRead = useMarkRead();
  const markUnread = useMarkUnread();
  const open = useUi((s) => s.open);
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
  ];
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
