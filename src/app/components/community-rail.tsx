/**
 * Your communities, as a narrow column of pictures in the order you
 * choose (drag). A dot says something's unread, a number says how many
 * mention you, a red cross says its community server isn't answering; + joins
 * or creates one; right-click for the community's menu.
 * With the layout down the side, it's on every screen with Direct messages
 * at the top (`home`).
 */
import { useNavigate, useParams, useRouterState } from "@tanstack/react-router";
import { motion, Reorder } from "motion/react";
import { Bell, BellOff, CheckCheck, LogIn, LogOut, MessageCircle, Plus, Settings, X } from "@selfchat/ui/icons";
import { useChats } from "../core/queries";
import { Avatar, Pane, cn, spring } from "@selfchat/ui";
import { firstTextChannel, hasUnread, mentionCount, useCommunities, type Community } from "../core/communities";
import { errorMessage } from "../core/errors";
import { useUi } from "../core/ui-store";
import { useContextMenu, type MenuItem } from "./people";
import { useCommunityDialog } from "./community-dialogs";

/** The menu for a community: its right-click menu in the rail. */
export function useCommunityItems() {
  const { readCommunity, setMuted, leave } = useCommunities.getState();
  const navigate = useNavigate();
  const params = useParams({ strict: false });
  const show = useCommunityDialog((s) => s.show);
  return (c: Community): MenuItem[] => [
    { label: "Mark as read", icon: <CheckCheck />, run: () => readCommunity(c.id) },
    c.muted
      ? { label: "Unmute community", icon: <Bell />, run: () => setMuted(c.id, false) }
      : { label: "Mute community", icon: <BellOff />, run: () => setMuted(c.id, true) },
    { label: "Community settings", icon: <Settings />, run: () => show("settings", c.id) },
    {
      label: "Leave community",
      icon: <LogOut />,
      danger: true,
      run: () => {
        if (!confirm(`Leave ${c.name}? You can join again with a new invite.`)) return;
        leave(c.id)
          .then(() => {
            if (params.communityId === c.id) void navigate({ to: "/communities" });
          })
          .catch((e) => alert(errorMessage(e)));
      },
    },
  ];
}

export function CommunityRail({ home = false }: { home?: boolean }) {
  const communities = useCommunities((s) => s.communities);
  const setOrder = useCommunities((s) => s.setOrder);
  const open = useUi((s) => s.open);
  const menu = useContextMenu();
  const items = useCommunityItems();
  const active = useParams({ strict: false }).communityId;

  return (
    <Pane className={cn("w-[64px] shrink-0 items-center", home && "max-md:hidden")}>
      {menu.menu}
      {home && (
        <>
          <HomeItem />
          <div aria-hidden className="h-px w-8 shrink-0 bg-line" />
        </>
      )}
      <Reorder.Group
        as="ul"
        axis="y"
        values={communities.map((c) => c.id)}
        onReorder={setOrder}
        aria-label="Your communities"
        className="flex min-h-0 w-full flex-1 flex-col items-center gap-2 overflow-x-hidden overflow-y-auto py-2.5"
      >
        {communities.map((c) => (
          <RailItem key={c.id} community={c} active={c.id === active} onContextMenu={(e) => menu.open(e, items(c))} />
        ))}
      </Reorder.Group>
      <div className="flex w-full justify-center border-t border-line py-2.5">
        <button
          type="button"
          aria-label="Join or create a community"
          data-tooltip="Join or create a community"
          data-tooltip-side="right"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            menu.open({ ...e, preventDefault: () => {}, clientX: r.right + 6, clientY: r.top - 90 }, [
              { label: "Join a community", icon: <LogIn />, run: () => open("joinCommunity") },
              { label: "Create a community", icon: <Plus />, run: () => open("createCommunity") },
            ]);
          }}
          className="flex size-10 items-center justify-center rounded-[13px] bg-surface-2 text-muted transition-colors hover:bg-hover hover:text-fg"
        >
          <Plus className="size-4" />
        </button>
      </div>
    </Pane>
  );
}

function RailItem({ community: c, active, onContextMenu }: { community: Community; active: boolean; onContextMenu: (e: React.MouseEvent) => void }) {
  const navigate = useNavigate();
  const lastChannel = useCommunities((s) => s.lastChannel[c.id]);
  const unread = hasUnread(c);
  const mentions = mentionCount(c);
  const offline = !!c.offline;
  // A community whose server isn't answering still opens: it says so there.
  const go = () => {
    const channel = (lastChannel && c.channels[lastChannel] ? lastChannel : null) ?? firstTextChannel(c);
    if (channel) void navigate({ to: "/communities/$communityId/$channelId", params: { communityId: c.id, channelId: channel } });
    else void navigate({ to: "/communities/$communityId", params: { communityId: c.id } });
  };
  return (
    <Reorder.Item
      as="li"
      value={c.id}
      transition={spring.smooth}
      whileDrag={{ scale: 1.08, zIndex: 10 }}
      className="relative flex w-full justify-center"
    >
      {/* The bar on the left edge: tall for where you are, a dot for unread. */}
      {active && <motion.span layoutId="rail-active" transition={spring.snappy} aria-hidden className="absolute top-2 bottom-2 -left-px w-[3px] rounded-r-full bg-volt" />}
      {!active && unread && <span aria-hidden className="absolute top-1/2 -left-px h-2 w-[3px] -translate-y-1/2 rounded-r-full bg-fg" />}
      <button
        type="button"
        onClick={go}
        onContextMenu={onContextMenu}
        aria-current={active ? "page" : undefined}
        aria-label={`${c.name}${offline ? ", not responding" : ""}${unread ? ", unread" : ""}${mentions ? `, ${mentions} mention${mentions === 1 ? "" : "s"}` : ""}`}
        data-tooltip={offline ? `${c.name} · Not responding` : c.name}
        data-tooltip-side="right"
        className="group relative flex size-11 items-center justify-center rounded-[14px]"
      >
        <Avatar
          name={c.name}
          color={c.color}
          size="md"
          className={cn(
            "size-11 rounded-[14px] text-sm transition-[filter,opacity]",
            (c.muted || offline) && !active && "opacity-55",
            offline && "grayscale",
            !active && "group-hover:brightness-110",
            active && "ring-2 ring-volt ring-offset-2 ring-offset-pane",
          )}
        />
        {offline ? (
          <span
            role="img"
            aria-label="Not responding"
            className="absolute -right-1 -bottom-1 flex size-[18px] items-center justify-center rounded-full bg-danger text-white ring-2 ring-pane"
          >
            <X className="size-3" strokeWidth={3} />
          </span>
        ) : mentions > 0 && (
          <span className="absolute -right-1 -bottom-1 min-w-[18px] rounded-full bg-volt px-1 text-center text-[11px] leading-[18px] font-semibold text-on-volt ring-2 ring-pane">
            {mentions > 99 ? "99+" : mentions}
          </span>
        )}
      </button>
    </Reorder.Item>
  );
}

/** Direct messages: your chats and groups, at the top of the column. */
function HomeItem() {
  const navigate = useNavigate();
  const here = useRouterState({ select: (s) => s.location.pathname.startsWith("/direct") });
  const chats = useChats().data ?? [];
  const unread = chats.reduce((n, c) => n + c.unread, 0);
  const waiting = chats.filter((c) => c.request || c.invitedBy).length;
  const count = unread + waiting;
  return (
    <div className="relative flex w-full justify-center pt-2.5 pb-2">
      {here && <motion.span layoutId="rail-active" transition={spring.snappy} aria-hidden className="absolute top-4.5 bottom-4 -left-px w-[3px] rounded-r-full bg-volt" />}
      <button
        type="button"
        onClick={() => void navigate({ to: "/direct" })}
        aria-current={here ? "page" : undefined}
        aria-label={`Direct messages${count ? `, ${count} unread` : ""}`}
        data-tooltip="Direct messages"
        data-tooltip-side="right"
        className={cn(
          "relative flex size-11 items-center justify-center rounded-[14px] transition-colors",
          here ? "bg-volt text-on-volt" : "bg-surface-2 text-muted hover:bg-hover hover:text-fg",
        )}
      >
        <MessageCircle className="size-5" />
        {count > 0 && (
          <span className="absolute -right-1 -bottom-1 min-w-[18px] rounded-full bg-volt px-1 text-center text-[11px] leading-[18px] font-semibold text-on-volt ring-2 ring-pane">
            {count > 99 ? "99+" : count}
          </span>
        )}
      </button>
    </div>
  );
}
