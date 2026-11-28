import { useNavigate, useRouterState } from "@tanstack/react-router";
import { LayoutGrid, MessageCircle, Search } from "@selfchat/ui/icons";
import { cn, Kbd, LivePill, LogoMark, CommunityTab } from "@selfchat/ui";
import { api } from "../core/api";
import { useCall, useChats } from "../core/queries";
import { findChannel, firstTextChannel, hasUnread, useCommunities } from "../core/communities";
import { useUi } from "../core/ui-store";
import { WindowControls, macButtonsSpace } from "./window-frame";
import { UpdatePill } from "./update-pill";
import { LiveCallPill } from "./call";
import { useSideLayout } from "./layout";

/** The two places: Direct messages, and Communities (each community is in the column beside its channels). */
export function Titlebar() {
  const side = useSideLayout();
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
  const communities = useCommunities((s) => s.communities);
  const lastCommunity = useCommunities((s) => s.lastCommunity);
  const lastChannel = useCommunities((s) => s.lastChannel);
  const communityUnread = communities.some(hasUnread);
  // Back to the community and channel you had open, or the first one.
  const openCommunities = () => {
    const c = communities.find((x) => x.id === lastCommunity) ?? communities[0];
    const channel = c && (lastChannel[c.id] ?? firstTextChannel(c));
    void (c && channel
      ? navigate({ to: "/communities/$communityId/$channelId", params: { communityId: c.id, channelId: channel } })
      : navigate({ to: "/communities" }));
  };
  // In a voice channel: a pill from anywhere to get back to it.
  const call = useCall().data;
  const live = call ? findChannel(call.chatId) : null;
  const mod = navigator.userAgent.includes("Mac") ? "⌘" : "Ctrl";

  return (
    <header data-tauri-drag-region className={cn("flex h-11 shrink-0 items-center gap-1 px-2", macButtonsSpace && "pl-20")}>
      <div data-tauri-drag-region className="flex items-center pr-2 pl-1.5">
        <LogoMark className="size-5" small />
      </div>
      {/* Down the side, Direct messages and the communities are in the column instead. */}
      <nav hidden={side} className="flex items-center gap-1" aria-label="Communities">
        <CommunityTab
          label="Direct messages"
          icon={<MessageCircle className="size-4" />}
          active={path.startsWith("/direct")}
          unread={unread}
          onClick={openDirect}
        />
        <CommunityTab
          label="Communities"
          icon={<LayoutGrid className="size-4" />}
          active={path.startsWith("/communities")}
          unread={communityUnread}
          onClick={openCommunities}
        />
      </nav>

      <div data-tauri-drag-region className="flex-1 self-stretch" />

      <LiveCallPill />
      {live && !(path.startsWith("/communities") && path.endsWith(live.channel.id)) && (
        <LivePill
          label={`${live.channel.name} · ${live.community.name}`}
          onClick={() => void navigate({ to: "/communities/$communityId/$channelId", params: { communityId: live.community.id, channelId: live.channel.id } })}
        />
      )}
      <UpdatePill />

      {api.kind === "preview" && (
        <span
          className="mr-1 rounded-full border border-warning/40 px-2 py-0.5 text-[11px] text-warning max-md:hidden"
          data-tooltip="Running in a browser without the Rust core. Nothing is encrypted."
          data-tooltip-side="bottom"
        >
          Browser preview
        </span>
      )}

      <button
        type="button"
        aria-label="Jump to…"
        onClick={() => open("launcher")}
        className="flex h-8 w-64 items-center gap-2 rounded-[10px] border border-line bg-pane px-2.5 text-[13px] text-faint hover:border-line-strong hover:text-muted max-md:w-auto"
      >
        <Search className="size-4" />
        {/* A phone has room for the icon only, and no keyboard shortcut. */}
        <span className="flex-1 text-left max-md:hidden">Jump to…</span>
        <span className="contents max-md:hidden">
          <Kbd>{mod}</Kbd>
          <Kbd>K</Kbd>
        </span>
      </button>

      <WindowControls />
    </header>
  );
}
