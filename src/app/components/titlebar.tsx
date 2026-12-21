import { useNavigate, useRouterState } from "@tanstack/react-router";
import { Search, LayoutGrid, MessageCircle } from "@selfchat/ui/icons";
import { cn, Kbd, LivePill, LogoMark, CommunityTab } from "@selfchat/ui";
import { api } from "../core/api";
import { useCall, useProfile, useChats } from "../core/queries";
import { findChannel, hasUnread, useCommunities } from "../core/communities";
import { useUi } from "../core/ui-store";
import { WindowControls, macButtonsSpace } from "./window-frame";
import { UpdatePill } from "./update-pill";
import { LiveCallPill } from "./call";
import { useSideLayout } from "./layout";
import { ChatTabs } from "./chat-tabs";

function CompactNavigation({ path }: { path: string }) {
  const navigate = useNavigate();
  const unread = useChats().data?.some((c) => c.unread > 0);
  const communityUnread = useCommunities((s) => s.communities.some(hasUnread));
  const setChannelsOpen = useUi((s) => s.setChannelsOpen);
  const inCommunities = path.startsWith("/communities");
  const showCommunities = () => {
    // The phone has no permanent community column. Open it even when
    // navigating directly to the last channel, or tapping the tab again.
    setChannelsOpen(true);
    if (!inCommunities) void navigate({ to: "/communities" });
  };
  return (
    <nav aria-label="Places" className="flex shrink-0">
      <CommunityTab label="Direct messages" icon={<MessageCircle className="size-4" />} active={path.startsWith("/direct")}
        unread={unread} onClick={() => { setChannelsOpen(false); void navigate({ to: "/direct" }); }} />
      <CommunityTab showLabel label="Communities" icon={<LayoutGrid className="size-4" />} active={inCommunities}
        unread={communityUnread} onClick={showCommunities} />
    </nav>
  );
}

export function Titlebar() {
  const side = useSideLayout();
  const navigate = useNavigate();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const open = useUi((s) => s.open);
  const profile = useProfile();
  // In a voice channel: a pill from anywhere to get back to it.
  const call = useCall().data;
  const live = call ? findChannel(call.chatId) : null;
  const mod = navigator.userAgent.includes("Mac") ? "⌘" : "Ctrl";

  return (
    <header data-tauri-drag-region className={cn("flex h-11 shrink-0 items-center gap-1 px-2", macButtonsSpace && "pl-20")}>
      <div data-tauri-drag-region className="flex items-center pr-2 pl-1.5 max-md:hidden">
        <LogoMark className="size-5" small />
      </div>
      {!side && <CompactNavigation path={path} />}
      {profile && <ChatTabs key={profile.identityId} account={profile.identityId} />}

      <div data-tauri-drag-region className="min-w-4 flex-1 self-stretch" />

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
          className="mr-1 rounded-full border border-warning/40 px-2 py-0.5 text-[11px] text-warning max-lg:hidden"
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
        className="flex h-8 w-48 shrink-0 items-center gap-2 rounded-[10px] border border-line bg-pane px-2.5 text-[13px] text-faint hover:border-line-strong hover:text-muted max-lg:w-auto"
      >
        <Search className="size-4 max-md:size-6" />
        {/* A phone has room for the icon only, and no keyboard shortcut. */}
        <span className="flex-1 text-left max-lg:hidden">Jump to…</span>
        <span className="contents max-lg:hidden">
          <Kbd>{mod}</Kbd>
          <Kbd>K</Kbd>
        </span>
      </button>

      <WindowControls />
    </header>
  );
}
