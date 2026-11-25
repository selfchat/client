import { useNavigate, useRouterState } from "@tanstack/react-router";
import { MessageCircle, Plus, Search } from "lucide-react";
import { Kbd, LogoMark, CommunityTab } from "@selfchat/ui";
import { api } from "../core/api";
import { useChats } from "../core/queries";
import { useUi } from "../core/ui-store";
import { WindowControls } from "./window-frame";
import { UpdatePill } from "./update-pill";
import { LiveCallPill } from "./call";

/** Communities are tabs here. Direct messages is always the first tab. */
export function Titlebar() {
  const navigate = useNavigate();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const open = useUi((s) => s.open);
  const chats = useChats().data ?? [];
  const unread = chats.some((c) => c.unread > 0);
  const lastChatId = useUi((s) => s.lastChatId);
  // From Settings, back to the chat you had open; in Direct messages, to Friends.
  const openDirect = () => {
    const last = !path.startsWith("/direct") && chats.find((c) => c.id === lastChatId && !c.closed);
    void (last ? navigate({ to: "/direct/$chatId", params: { chatId: last.id } }) : navigate({ to: "/direct" }));
  };
  const mod = navigator.userAgent.includes("Mac") ? "⌘" : "Ctrl";

  return (
    <header data-tauri-drag-region className="flex h-11 shrink-0 items-center gap-1 px-2">
      <div data-tauri-drag-region className="flex items-center pr-2 pl-1.5">
        <LogoMark className="size-5" small />
      </div>
      <nav className="flex items-center gap-1" aria-label="Communities">
        <CommunityTab
          label="Direct messages"
          icon={<MessageCircle className="size-4" />}
          active={path.startsWith("/direct")}
          unread={unread}
          onClick={openDirect}
        />
        <button
          type="button"
          aria-label="Create or join a community"
          data-tooltip="Create or join a community"
          data-tooltip-side="bottom"
          onClick={() => open("createCommunity")}
          className="flex size-8 items-center justify-center rounded-[10px] text-faint hover:bg-hover hover:text-fg"
        >
          <Plus className="size-4" />
        </button>
      </nav>

      <div data-tauri-drag-region className="flex-1 self-stretch" />

      <LiveCallPill />
      <UpdatePill />

      {api.kind === "preview" && (
        <span
          className="mr-1 rounded-full border border-warning/40 px-2 py-0.5 text-[11px] text-warning"
          data-tooltip="Running in a browser without the Rust core. Nothing is encrypted."
          data-tooltip-side="bottom"
        >
          Browser preview
        </span>
      )}

      <button
        type="button"
        onClick={() => open("launcher")}
        className="flex h-8 w-64 items-center gap-2 rounded-[10px] border border-line bg-pane px-2.5 text-[13px] text-faint hover:border-line-strong hover:text-muted"
      >
        <Search className="size-4" />
        <span className="flex-1 text-left">Jump to…</span>
        <Kbd>{mod}</Kbd>
        <Kbd>K</Kbd>
      </button>

      <WindowControls />
    </header>
  );
}
