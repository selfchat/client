import { useRouter } from "@tanstack/react-router";
import { Plus as NewTabIcon } from "@selfchat/ui/icons";
import { channelPath } from "../core/chat-tabs";
/**
 * A community's channels: its name and menu at the top, channels outside any
 * category, then categories you can fold, each with its channels and voice
 * channels. People in a voice channel show under it. Members who may manage
 * channels can drag channels and categories (or move them from their menus)
 * and add a channel from a category's +.
 */
import { LiveBadge } from "./game-activity";
import { VoiceActivity } from "./community-voice";
import { Video, VolumeOff } from "@selfchat/ui/icons";
import { useRef } from "react";
import { useNavigate } from "@tanstack/react-router";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { ArrowDown, ArrowUp, BellOff, CheckCheck, ChevronDown, Copy, Folder, FolderInput, FolderPlus, Hash, Lock, MicOff, Plus, Settings, ShieldCheck, Trash2, UserPlus, Volume2, X } from "@selfchat/ui/icons";
import { Button, CountBadge, Pane, PaneHeader, RoomRow, cn, collapse, spring, toast } from "@selfchat/ui";
import { api, errorMessage } from "../core/api";
import { useCall } from "../core/queries";
import { isPrivate } from "../lib/permissions";
import { may, canManageChannels, useCommunities, type Category, type Community, type Channel } from "../core/communities";
import { categoryStep, listOf, placeOf, stepOf, type Place } from "../lib/channel-order";
import { useUi } from "../core/ui-store";
import { CallDock } from "./call-dock";
import { useStreamCard } from "./call-stage";
import { MeCard } from "./status-menu";
import { inGroups, useContextMenu, type MenuItem } from "./menu";
import { communityBannerStyle } from "./community-pictures";
import { useCommunityAction } from "./community-dialogs";
import { TalkingAvatar, joinVoiceChannel, useVoiceChannel, useVoicePersonMenu, voiceCount } from "./community-voice";
import { DragGhost, DropSlot, useChannelDrag, type ChannelDnd } from "./community-channel-dnd";
import { PaneResizeHandle, usePaneWidth } from "./pane-resize";
import { useNarrow } from "../lib/narrow";
import { useChannelNotifications } from "./channel-notifications";
import { useCommunityPrefs } from "../lib/community-prefs";
import { useCommunityItems } from "./community-rail";
import { menuAtButton } from "../lib/menu-point";

/** Where a menu opens: the pointer, or where a finger was held. */
type MenuAt = { clientX: number; clientY: number; preventDefault: () => void };

/** What the rows need from the pane. */
interface List {
  /** The community as it's shown: while dragging, with the dragged item where it would land. */
  community: Community;
  manage: boolean;
  active: string | undefined;
  dnd: ChannelDnd;
  /** Changes when the order does, so rows only glide when something moved. */
  order: string;
  channelMenu: (at: MenuAt, channelId: string) => void;
  categoryMenu: (at: MenuAt, categoryId: string) => void;
}

export function ChannelsPane({ community, activeChannel, className }: { community: Community; activeChannel: string | undefined; className?: string }) {
  const router = useRouter();
  const menu = useContextMenu();
  const show = useCommunityAction();
  const { readCommunity, readChannel, moveChannel, moveCategory } = useCommunities.getState();
  const manage = canManageChannels(community);
  const scroller = useRef<HTMLDivElement>(null);
  const dnd = useChannelDrag(community, manage, scroller);
  const shown = dnd.layout;
  const narrow = useNarrow();
  const width = usePaneWidth("channels", 248, 200, 420);
  const communityItems = useCommunityItems("name");
  const order = `${dnd.drag?.id ?? ""}|${shown.loose.join()}|${shown.categories.map((k) => `${k.id}:${k.channels.join()}`).join("|")}`;

  // Moving from a menu keeps the keyboard where it was: on what moved.
  const refocus = (selector: string, fallback?: string) =>
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const el = scroller.current?.querySelector<HTMLElement>(selector) ?? (fallback ? scroller.current?.querySelector<HTMLElement>(fallback) : null);
        el?.focus();
      }),
    );

  const moveTo = (channelId: string, to: Place) => {
    moveChannel(community.id, channelId, to);
    const k = community.categories.find((c) => c.id === to.category);
    dnd.announce(`Moved ${community.channels[channelId]!.name} to ${k ? k.name : "no category"}, position ${to.index + 1}.`);
    refocus(`[data-dnd-row="${channelId}"] button`, k ? `[data-dnd-head="${k.id}"] button` : undefined);
  };

  const notifications = useChannelNotifications();
  const channelMenu: List["channelMenu"] = (at, channelId) => {
    const channel = community.channels[channelId]!;
    const groups: MenuItem[][] = [[
      { label: "Open in new tab", icon: <NewTabIcon />, run: () => router.history.push(channelPath(community.id, channelId), { newChatTab: true }) },
      { label: "Mark as read", icon: <CheckCheck />, run: () => readChannel(community.id, channelId) },
    ], notifications(community, channel)];
    const here = placeOf(community, channelId);
    if (manage && here) {
      const up = stepOf(community, channelId, -1);
      const down = stepOf(community, channelId, 1);
      const targets: { id: string | null; name: string }[] = [{ id: null, name: "No category" }, ...community.categories];
      groups.push([
        { label: "Move up", icon: <ArrowUp />, disabled: !up, run: () => up && moveTo(channelId, up) },
        { label: "Move down", icon: <ArrowDown />, disabled: !down, run: () => down && moveTo(channelId, down) },
        {
          label: "Move to category",
          icon: <FolderInput />,
          run: () => {},
          items: targets.map((t) => ({
            label: t.name,
            icon: null,
            disabled: t.id === here.category,
            // To the end of that list.
            run: () => moveTo(channelId, { category: t.id, index: listOf(community, t.id)?.length ?? 0 }),
          })),
        },
      ], [
        { label: channel.kind === "voice" ? "Voice channel settings" : "Channel settings", icon: <Settings />, run: () => show("channelSettings", community.id, channelId) },
        { label: "Clone channel", icon: <Copy />, run: () => void cloneChannel(community.id, channelId) },
        { label: "Permissions", icon: <ShieldCheck />, run: () => show("permissions", community.id, channelId) },
      ], [
        { label: "Delete channel", icon: <Trash2 />, danger: true, run: () => show("deleteChannel", community.id, channelId) },
      ]);
    }
    menu.open(at, inGroups(...groups), {
      about: { name: channel.name, color: community.color, picture: channel.kind === "voice" ? <Volume2 /> : <Hash /> },
    });
  };

  /** A copy of a channel below it, saying how it went. */
  const cloneChannel = async (communityId: string, channelId: string) => {
    const name = community.channels[channelId]?.name ?? "the channel";
    toast({ id: "clone-channel", kind: "busy", text: `Cloning ${name}…` });
    try {
      await useCommunities.getState().cloneChannel(communityId, channelId);
      toast({ id: "clone-channel", text: `Cloned ${name}` });
    } catch (e) {
      toast({ id: "clone-channel", kind: "error", text: `Couldn't clone ${name}: ${errorMessage(e)}` });
    }
  };

  const categoryMenu: List["categoryMenu"] = (at, categoryId) => {
    if (!manage) return;
    const step = (direction: -1 | 1, label: string, icon: React.ReactNode): MenuItem => {
      const index = categoryStep(community, categoryId, direction);
      return {
        label,
        icon,
        disabled: index === null,
        run: () => {
          if (index === null) return;
          moveCategory(community.id, categoryId, index);
          dnd.announce(`Moved ${community.categories.find((k) => k.id === categoryId)!.name} to position ${index + 1}.`);
          refocus(`[data-dnd-head="${categoryId}"] button`);
        },
      };
    };
    const items = inGroups([
      { label: "Add a channel", icon: <Plus />, run: () => show("addChannel", community.id, categoryId) },
    ], [
      step(-1, "Move up", <ArrowUp />),
      step(1, "Move down", <ArrowDown />),
    ], [
      { label: "Category settings", icon: <Settings />, run: () => show("renameCategory", community.id, categoryId) },
      { label: "Permissions", icon: <ShieldCheck />, run: () => show("permissions", community.id, categoryId) },
    ], [
      { label: "Delete category", icon: <Trash2 />, danger: true, run: () => show("deleteCategory", community.id, categoryId) },
    ]);
    const { name } = community.categories.find((k) => k.id === categoryId)!;
    menu.open(at, items, { about: { name, color: community.color, picture: <Folder /> } });
  };

  const list: List = { community: shown, manage, active: activeChannel, dnd, order, channelMenu, categoryMenu };
  const dragged = dnd.drag;
  const ghost = dnd.ghost;
  const ghostChannel = ghost?.kind === "channel" ? community.channels[ghost.id] : undefined;
  const ghostCategory = ghost?.kind === "category" ? community.categories.find((k) => k.id === ghost.id) : undefined;

  return (
    <>
    <Pane glow={community.color} className={cn("w-[248px] shrink-0 max-md:max-w-[calc(100vw-88px)]", className)} style={narrow ? undefined : { width: width.width }}>
      {menu.menu}
      {community.banner && <div aria-hidden className="aspect-[3/1] w-full shrink-0" style={communityBannerStyle(community)} />}
      <PaneHeader className="px-2">
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={menu.expanded}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            menu.open(menuAtButton(e, r.left + 4, r.bottom + 4), communityItems(community));
          }}
          className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-[10px] px-2 text-left hover:bg-hover"
        >
          <span className="min-w-0 flex-1 truncate font-display text-[15px] font-semibold tracking-tight">{community.name}</span>
          {community.offline && (
            <span
              role="img"
              aria-label="Not responding"
              data-tooltip="Its server isn't responding"
              data-tooltip-side="bottom"
              className="flex size-4 shrink-0 items-center justify-center rounded-full bg-danger text-white"
            >
              <X className="size-2.5" strokeWidth={3} />
            </span>
          )}
          {community.muted && <BellOff aria-label="Muted" className="size-3.5 shrink-0 text-faint" />}
          <motion.span animate={{ rotate: menu.expanded ? 180 : 0 }} transition={spring.snappy} className="flex shrink-0 text-faint">
            <ChevronDown className="size-4" />
          </motion.span>
        </button>
        {may(community, "invite") && (
          <Button variant="ghost" size="icon-sm" aria-label="Invite people" data-tooltip="Invite people" data-tooltip-side="bottom" onClick={() => show("invite", community.id)}>
            <UserPlus />
          </Button>
        )}
      </PaneHeader>

      {/* `relative` and `layoutScroll`: dragging measures rows against this list, and they glide right when it's scrolled. */}
      <motion.div
        ref={scroller}
        layoutScroll
        className="relative flex-1 overflow-x-hidden overflow-y-auto p-2"
        // Right-click between channels: what you can add or do here. A row's own menu comes first.
        onContextMenu={(e) => {
          if (e.defaultPrevented) return;
          menu.open(e, [
            ...(manage
              ? [
                  { label: "Add a channel", icon: <Plus />, run: () => show("addChannel", community.id, null) },
                  { label: "Add a category", icon: <FolderPlus />, run: () => show("addCategory", community.id) },
                ]
              : []),
            { label: "Invite people", icon: <UserPlus />, run: () => show("invite", community.id) },
            { label: "Mark all as read", icon: <CheckCheck />, run: () => readCommunity(community.id) },
          ]);
        }}
      >
        <LayoutGroup key={community.id}>
          <ChannelList {...list} category={null} ids={shown.loose} />
          {shown.categories.map((k) =>
            dragged?.kind === "category" && dragged.id === k.id ? (
              <DropSlot key="drop-slot" height={dragged.slotHeight} offset={12} />
            ) : (
              <CategoryBlock key={k.id} {...list} category={k} />
            ),
          )}
        </LayoutGroup>
        {community.loose.length === 0 && community.categories.length === 0 && <p className="px-3 py-6 text-center text-[13px] text-muted">No channels yet.</p>}
      </motion.div>
      <p role="status" aria-live="polite" className="sr-only">
        {dnd.announcement}
      </p>
      <DragGhost dnd={dnd}>
        {ghostChannel && <ChannelContent community={community} channel={ghostChannel} active={ghostChannel.id === activeChannel} />}
        {ghostCategory && (
          <div className="flex items-center gap-1 px-1.5 py-1 text-[11.5px] font-semibold tracking-wide text-muted uppercase">
            <ChevronDown className={cn("size-3.5", ghostCategory.folded && "-rotate-90")} />
            <span className="min-w-0 flex-1 truncate">{ghostCategory.name}</span>
            <span className="rounded-full bg-surface-2 px-1.5 text-[11px] normal-case">
              {ghostCategory.channels.length} {ghostCategory.channels.length === 1 ? "channel" : "channels"}
            </span>
          </div>
        )}
      </DragGhost>
      <CallDock />
      <MeCard />
    </Pane>
    {!narrow && <PaneResizeHandle label="Channel list width" pane={width} />}
    </>
  );
}

function CategoryBlock({ category: k, ...list }: List & { category: Category }) {
  const { community, manage, dnd, order, categoryMenu } = list;
  const fold = useCommunities((s) => s.fold);
  const show = useCommunityAction();
  const channels = k.channels.map((id) => community.channels[id]!).filter(Boolean);
  const unread = channels.some((r) => !r.muted && r.unread > 0);
  const mentions = channels.reduce((n, r) => n + (r.muted ? 0 : r.mentions), 0);
  const drag = dnd.drag;
  // A channel held over a folded category: it will go to the end of it.
  const into = k.folded && drag?.kind === "channel" && drag.place.category === k.id;
  return (
    <motion.section layout="position" layoutDependency={order} transition={spring.smooth} data-dnd-category={k.id} className="pt-3" aria-labelledby={`cat-${k.id}`}>
      <div
        {...dnd.source("category", k.id, (at) => categoryMenu({ clientX: at.x, clientY: at.y, preventDefault: () => {} }, k.id))}
        onContextMenu={(e) => categoryMenu(e, k.id)}
        data-dnd-head={k.id}
        className={cn("flex items-center gap-0.5 rounded-md px-0.5", manage && "touch-manipulation select-none [-webkit-touch-callout:none]", into && "bg-volt-soft")}
      >
        <button
          type="button"
          id={`cat-${k.id}`}
          aria-expanded={!k.folded}
          onClick={() => fold(community.id, k.id)}
          className={cn(
            "flex min-h-6 min-w-0 flex-1 items-center gap-1 rounded-md px-1 text-left text-[11.5px] font-semibold tracking-wide uppercase hover:text-muted pointer-coarse:min-h-8",
            into ? "text-volt-text" : k.folded && unread ? "text-fg" : "text-faint",
          )}
        >
          <motion.span animate={{ rotate: k.folded ? -90 : 0 }} transition={spring.snappy} className="flex">
            <ChevronDown className="size-3.5" />
          </motion.span>
          <span className="truncate">{k.name}</span>
          {k.folded && unread && mentions === 0 && <span aria-label="Unread" className="ml-auto size-1.5 rounded-full bg-fg" />}
          <CountBadge count={k.folded ? mentions : 0} className="ml-auto" />
        </button>
        {manage && (
          <button
            type="button"
            data-no-drag
            aria-label={`Category settings for ${k.name}`}
            data-tooltip={`Category settings for ${k.name}`}
            onClick={() => show("renameCategory", community.id, k.id)}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-faint hover:bg-hover hover:text-fg pointer-coarse:size-8"
          >
            <Settings className="size-4" />
          </button>
        )}
        {manage && (
          <button
            type="button"
            data-no-drag
            aria-label={`Add a channel to ${k.name}`}
            data-tooltip={`Add a channel to ${k.name}`}
            onClick={() => show("addChannel", community.id, k.id)}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-faint hover:bg-hover hover:text-fg pointer-coarse:size-8"
          >
            <Plus className="size-4" />
          </button>
        )}
      </div>
      {into && drag && <DropSlot key="drop-slot" height={drag.slotHeight} />}
      <AnimatePresence initial={false}>
        {!k.folded ? (
          <motion.div key="channels" {...collapse} className="-ml-2 overflow-hidden pl-2">
            <ChannelList {...list} category={k.id} ids={k.channels} />
            {k.channels.length === 0 && <p className="px-2 py-1.5 text-[12.5px] text-faint">No channels in this category.</p>}
          </motion.div>
        ) : (
          // Folded, it still shows the channel you're in and those with something new.
          <motion.div key="folded" {...collapse} className="-ml-2 overflow-hidden pl-2">
            <ChannelList
              {...list}
              category={k.id}
              ids={k.channels.filter((id) => id === list.active || (!community.channels[id]?.muted && (community.channels[id]?.unread ?? 0) > 0))}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </motion.section>
  );
}

/** One list of channels (a category's, or the loose ones), with the drop slot where a dragged channel would land. */
function ChannelList({ category, ids, ...list }: List & { category: string | null; ids: string[] }) {
  const { community, manage, active, dnd, order, channelMenu } = list;
  const drag = dnd.drag;
  // Muted channels you chose to hide, except the one you're in.
  const hideMuted = useCommunityPrefs((s) => !!s.prefs[community.id]?.hideMuted);
  return (
    <div data-dnd-list={category ?? ""} className="flex flex-col gap-0.5">
      {ids.map((id) => {
        const channel = community.channels[id];
        if (!channel) return null;
        if (hideMuted && channel.muted && id !== active) return null;
        if (drag?.kind === "channel" && drag.id === id) return <DropSlot key="drop-slot" height={drag.slotHeight} />;
        return (
          <motion.div
            key={id}
            layout="position"
            layoutDependency={order}
            transition={spring.smooth}
            {...dnd.source("channel", id, (at) => channelMenu({ clientX: at.x, clientY: at.y, preventDefault: () => {} }, id))}
            data-voice-room={channel.kind === "voice" ? id : undefined}
            data-community={community.id}
            data-dnd-row={id}
            className={cn(manage && "touch-manipulation select-none [-webkit-touch-callout:none]")}
          >
            <ChannelContent community={community} channel={channel} active={id === active} onContextMenu={(e) => channelMenu(e, id)} />
          </motion.div>
        );
      })}
    </div>
  );
}

/** A channel's row, with the people in it under a voice channel. */
function ChannelContent({ community, channel, active, onContextMenu }: { community: Community; channel: Channel; active: boolean; onContextMenu?: (e: React.MouseEvent) => void }) {
  const navigate = useNavigate();
  const setChannelsOpen = useUi((s) => s.setChannelsOpen);
  const call = useCall().data;
  const voice = channel.kind === "voice";
  const go = () => {
    setChannelsOpen(false);
    void navigate({ to: "/communities/$communityId/$channelId", params: { communityId: community.id, channelId: channel.id } });
    // A voice channel joins as you click it. Already in it, you only go back to it.
    if (!voice || call?.chatId === channel.id) return;
    if (call) void api.hangUp().then(() => joinVoiceChannel(channel.id)).catch(() => alert("Couldn’t leave the current call."));
    else void joinVoiceChannel(channel.id);
  };
  const unread = !channel.muted && channel.unread > 0;
  const show = useCommunityAction();
  const k = community.categories.find((c) => c.channels.includes(channel.id));
  const locked = isPrivate(channel.followsCategory && k ? k.overrides : channel.overrides);
  const manage = canManageChannels(community);
  const kind = voice ? "Voice channel" : "Channel";
  const small = "flex size-6 items-center justify-center rounded-md text-faint hover:bg-surface-2 hover:text-fg [&_svg]:size-4";
  return (
    <div className="relative">
      {/* Something new: a mark at the pane's edge, beside a bold name. */}
      {unread && !active && <span aria-hidden className="absolute top-1/2 -left-2 h-2 w-1 -translate-y-1/2 rounded-r-full bg-fg" />}
      <RoomRow
        title={channel.name}
        icon={
          <span className="relative flex" aria-label={locked ? `Private ${kind.toLowerCase()}` : undefined} role={locked ? "img" : undefined}>
            {voice ? <Volume2 /> : <Hash />}
            {locked && <Lock className="absolute -right-1 -bottom-1 !size-2.5 rounded-sm bg-pane text-muted" />}
          </span>
        }
        active={active}
        bold={unread}
        faint={channel.muted}
        unread={channel.muted ? 0 : channel.mentions}
        trailing={voice && voiceCount(channel, call?.chatId === channel.id) ? <VoiceActivity key={channel.id} channel={channel} joined={call?.chatId === channel.id} /> : undefined}
        hoverAction={
          <>
            {may(community, "invite") && <button type="button" aria-label="Invite people" data-tooltip="Invite people" onClick={() => show("invite", community.id)} className={small}>
              <UserPlus />
            </button>}
            {manage && (
              <button
                type="button"
                aria-label={`${kind} settings`}
                data-tooltip={`${kind} settings`}
                onClick={() => show("channelSettings", community.id, channel.id)}
                className={small}
              >
                <Settings />
              </button>
            )}
          </>
        }
        onClick={go}
        onContextMenu={onContextMenu}
      />
      {voice && <VoiceList community={community} channel={channel} />}
    </div>
  );
}

/** Under a voice channel: who's in it, with a ring around whoever's talking. */
function VoiceList({ community, channel }: { community: Community; channel: Channel }) {
  const people = useVoiceChannel(community, channel);
  const menu = useVoicePersonMenu(community, channel);
  const stream = useStreamCard(community, channel, people);
  return (
    <ul aria-label={`In ${channel.name}`} className="mt-0.5 mb-1 flex flex-col gap-1 pl-7">
      <AnimatePresence initial={false}>
        {people.map((p) => (
          <motion.li
            key={p.id}
            {...menu.source(p)}
            {...stream.source(p)}
            layout="position"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0, transition: spring.smooth }}
            exit={{ opacity: 0, transition: { duration: 0.1 } }}
            tabIndex={0}
            aria-label={p.you ? `${p.name} (you)` : p.name}
            onContextMenu={(e) => menu.open(e, p)}
            onKeyDown={(e) => {
              if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
              const r = e.currentTarget.getBoundingClientRect();
              menu.open(menuAtButton(e, r.left + 24, r.bottom), p);
            }}
            className="flex items-center gap-2 rounded-lg px-1.5 py-0.5 outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-volt"
          >
            <TalkingAvatar person={p} size="xs" />
            <span className={cn("min-w-0 flex-1 truncate text-[13px]", p.talking ? "text-fg" : "text-muted")}>
              {p.name}
              {p.you && <span className="text-faint"> (you)</span>}
              {p.game && <span className="block truncate text-[11.5px] text-muted">Playing {p.game.title}</span>}
            </span>
            {p.live && (
              <button type="button" aria-label={p.you ? "Show your stream" : `Watch ${p.name}'s stream`} onClick={() => stream.watch(p.id)} className="flex rounded-full">
                <LiveBadge small />
              </button>
            )}
            {p.camera && <Video aria-label="Camera on" className="size-3.5 shrink-0 text-faint" />}
            {p.deafened && <VolumeOff aria-label="Sound off" className="size-3.5 shrink-0 text-faint" />}
            {(p.muted || p.silenced) && (
              <MicOff aria-label={p.silenced ? "Microphone turned off by a moderator" : "Microphone off"} className={cn("size-3.5 shrink-0", p.silenced ? "text-danger" : "text-faint")} />
            )}
          </motion.li>
        ))}
      </AnimatePresence>
      {menu.element}
      {stream.card}
    </ul>
  );
}
