/**
 * What you can do with a chat from the chat list's right-click menu or the
 * chat's own menu: mark it read or unread, close it, clear its history.
 */
import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Bell, BellOff, Check, CheckCheck, Eraser, MailOpen, Music, Volume2, X } from "lucide-react";
import { Button, Dialog } from "@selfchat/ui";
import { api, errorMessage, type ChatSummary } from "../core/api";
import { qk, useAppState, useChats, useMarkRead, useMarkUnread } from "../core/queries";
import { playRaw } from "../core/sounds";
import { CHAT_SOUNDS, type ChatSound } from "../lib/sound-rules";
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
    { label: "Notification sound…", icon: <Music />, run: () => open("chatSound", chat.id) },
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

const SOUND_LABELS: Record<ChatSound, string> = {
  message: "Chime",
  bell: "Bell",
  drop: "Drop",
  pluck: "Pluck",
  glass: "Glass",
};

/** Picks a chat's own sound for new messages, with a preview of each. */
export function ChatSoundDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const chatId = useUi((s) => s.dialogChatId);
  const chat = useChats().data?.find((c) => c.id === chatId);
  const volume = useAppState().data?.settings.soundVolume ?? 100;
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const current = chat?.sound ?? null;
  const choose = async (sound: ChatSound | null) => {
    if (!chatId) return;
    try {
      await api.setChatSound(chatId, sound);
      void qc.invalidateQueries({ queryKey: qk.chats });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const options: { value: ChatSound | null; label: string; play: ChatSound }[] = [
    { value: null, label: "Default", play: "message" },
    ...CHAT_SOUNDS.filter((s) => s !== "message").map((s) => ({ value: s, label: SOUND_LABELS[s], play: s })),
  ];
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Notification sound"
      description="The sound for new messages here, so you know who it is without looking."
      className="max-w-sm"
    >
      <div role="radiogroup" aria-label="Notification sound" className="flex flex-col gap-1">
        {options.map((o) => {
          const on = current === o.value;
          return (
            <div key={o.label} className="flex items-center gap-1">
              <button
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => {
                  playRaw(o.play, volume);
                  void choose(o.value);
                }}
                className="flex flex-1 items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13.5px] hover:bg-hover"
              >
                <span className="flex size-4 items-center justify-center text-volt-text">{on && <Check className="size-4" />}</span>
                {o.label}
              </button>
              <Button size="icon-sm" variant="ghost" aria-label={`Play ${o.label}`} data-tooltip="Play" onClick={() => playRaw(o.play, volume)}>
                <Volume2 />
              </Button>
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-[12.5px] text-faint">Mute and Do not disturb still keep it quiet. Your other devices use it too.</p>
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
