import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Search } from "@selfchat/ui/icons";
import { TOUCH, Dialog } from "@selfchat/ui";
import { api, errorMessage, type Message } from "../core/api";
import { useChats } from "../core/queries";
import { ChatAvatar } from "../routes/_app/direct";

/** Picks a chat to forward a message to. */
export function ForwardDialog({ message, onClose }: { message: Message | null; onClose: () => void }) {
  const chats = (useChats().data ?? []).filter((c) => !c.left && !c.invitedBy);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const navigate = useNavigate();
  const shown = chats.filter((c) => c.title.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <Dialog
      open={!!message}
      onClose={() => {
        setQuery("");
        setError(null);
        onClose();
      }}
      title="Forward to"
      description={message?.body ? `“${message.body.slice(0, 80)}${message.body.length > 80 ? "…" : ""}”` : undefined}
    >
      <label className="flex h-10 items-center gap-2 rounded-xl border border-line bg-surface px-3 focus-within:border-line-strong">
        <Search className="size-4 text-faint" />
        <input
          autoFocus={!TOUCH}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search chats"
          aria-label="Search chats"
          className="flex-1 bg-transparent text-fg outline-none placeholder:text-faint"
        />
      </label>
      {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}
      <div className="mt-3 max-h-80 overflow-y-auto">
        {shown.map((c) => (
          <button
            key={c.id}
            type="button"
            disabled={!!busy}
            onClick={async () => {
              if (!message) return;
              setBusy(c.id);
              setError(null);
              try {
                await api.forwardMessage(message.id, c.id);
                onClose();
                void navigate({ to: "/direct/$chatId", params: { chatId: c.id } });
              } catch (e) {
                setError(errorMessage(e));
              } finally {
                setBusy(null);
              }
            }}
            className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-hover"
          >
            <ChatAvatar chat={c} size="sm" />
            <span className="flex-1 truncate">{c.title}</span>
            <span className="text-[12.5px] text-faint">{busy === c.id ? "Sending…" : "Send"}</span>
          </button>
        ))}
        {shown.length === 0 && <p className="py-6 text-center text-muted">No chats match.</p>}
      </div>
    </Dialog>
  );
}
