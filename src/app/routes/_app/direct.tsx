import { useRouter } from "@tanstack/react-router";
import { Plus as NewTabIcon } from "@selfchat/ui/icons";
import { chatPath } from "../../core/chat-tabs";
import { Outlet, createFileRoute, useNavigate, useParams } from "@tanstack/react-router";
import { plainText } from "../../lib/markdown";
import { useState } from "react";
import { JoinCall } from "../../components/call";
import { CallDock } from "../../components/call-dock";
import { AnimatePresence, motion } from "motion/react";
import { BellOff, ChevronDown, ChevronLeft, MessageCircle, Phone, Plus, Users } from "@selfchat/ui/icons";
import { Avatar, Button, GroupAvatar, Pane, PaneHeader, RoomRow, StatusIcon, cn, collapse, spring } from "@selfchat/ui";
import type { ChatSummary } from "../../core/api";
import { useChats, useProfile, useTyping } from "../../core/queries";
import { PlayingLine } from "../../components/member-doing";
import { MeCard } from "../../components/status-menu";
import { FilesArriving } from "../../components/files-arriving";
import { personItems, useContextMenu, usePeopleActions } from "../../components/people";
import { mutedText, useChatItems } from "../../components/chat-actions";
import { useUi } from "../../core/ui-store";
import { useNarrow } from "../../lib/narrow";
import { PaneResizeHandle, usePaneWidth } from "../../components/pane-resize";
import { hasDraft, useDrafts } from "../../core/drafts";
import { requestsLabel, shortTime } from "../../lib/format";
import { callRowText } from "../../lib/group-call";

export const Route = createFileRoute("/_app/direct")({
  component: DirectLayout,
});

function DirectLayout() {
  const narrow = useNarrow();
  const chatId = useParams({ strict: false }).chatId;
  const friends = useUi((s) => s.friendsOpen);
  // A phone shows one screen at a time: your chats, or the one you opened.
  if (narrow) return chatId || friends ? <Outlet /> : <ChatList />;
  return (
    <>
      <ChatList />
      <Outlet />
    </>
  );
}

/** On a phone: back to your chats from a chat or Friends. */
export function BackToChats() {
  const narrow = useNarrow();
  const navigate = useNavigate();
  const setFriendsOpen = useUi((s) => s.setFriendsOpen);
  if (!narrow) return null;
  return (
    <Button
      variant="ghost"
      size="bar"
      aria-label="Back to your chats"
      className="-ml-1 shrink-0"
      onClick={() => {
        setFriendsOpen(false);
        void navigate({ to: "/direct" });
      }}
    >
      <ChevronLeft />
    </Button>
  );
}

export function ChatAvatar({ chat, size = "md" }: { chat: ChatSummary; size?: "sm" | "md" | "lg" | "xl" }) {
  if (chat.kind === "group") return <GroupAvatar people={chat.members} size={size} />;
  const other = chat.members[0];
  return (
    <Avatar
      name={other?.name ?? "?"}
      color={other?.color ?? "#6c7168"}
      src={other?.avatar}
      size={size}
      // Only friends share their status.
      status={other?.friend && !other.blocked ? other.presence : undefined}
    />
  );
}

/** Why a group you were in has ended: who deleted it, or that you were removed. */
export function endedText(chat: ChatSummary) {
  if (!chat.deletedBy) return "You were removed from this group.";
  const name = chat.members.find((m) => m.identityId === chat.deletedBy)?.name ?? "Someone";
  return `${name} deleted this group.`;
}

function subtitleFor(chat: ChatSummary) {
  const last = chat.lastMessage;
  if (chat.left) return chat.deletedBy ? endedText(chat).slice(0, -1) : "You were removed";
  if (last?.deleted) return "A message was deleted";
  if (last) {
    const who = last.mine
      ? "You: "
      : chat.kind === "group"
        ? `${chat.members.find((m) => m.identityId === last.authorId)?.name ?? "Someone"}: `
        : "";
    return `${who}${plainText(last.body)}`;
  }
  if (!chat.ready) return "Setting up encryption…";
  return chat.kind === "group" ? `${chat.members.length + 1} people` : "Say hello";
}

function ChatRow({ chat, active, onClick }: { chat: ChatSummary; active: boolean; onClick: () => void }) {
  const typing = useTyping(chat.id).data ?? [];
  const actions = usePeopleActions();
  const router = useRouter();
  const menu = useContextMenu();
  const chatItems = useChatItems();
  const person = chat.kind === "direct" ? chat.members[0] : undefined;
  const last = chat.lastMessage;
  const draft = useDrafts((s) => s.drafts[chat.id]);
  const files = draft ? draft.files.length + draft.paths.length : 0;
  const meId = useProfile()?.identityId;
  const going = chat.kind === "group" && !chat.left ? callRowText(chat, meId) : null;
  const subtitle =
    going ? (
      <span className="flex items-center gap-1 text-success">
        <Phone className="size-3 shrink-0" />
        <span className="truncate">{going}</span>
      </span>
    ) : typing.length > 0 ? (
      <span className="text-volt-text">
        {chat.kind === "group" ? `${typing[0]} is typing…` : "typing…"}
      </span>
    ) : !active && hasDraft(draft) ? (
      <span className="truncate">
        <span className="font-medium text-danger">Draft:</span>{" "}
        {draft.text.trim() || (files === 1 ? "1 file" : `${files} files`)}
      </span>
    ) : person?.friend && !person.blocked && person.game && !chat.unread && last?.status !== "failed" ? (
      <PlayingLine game={person.game} />
    ) : last?.mine && !chat.left ? (
      <span className="flex items-center gap-1">
        <StatusIcon status={last.status} className="size-3 shrink-0" />
        <span className="truncate">{subtitleFor(chat)}</span>
      </span>
    ) : (
      subtitleFor(chat)
    );
  return (
    <>
    {menu.menu}
    <RoomRow
      onContextMenu={(e) => menu.open(e, [{ label: "Open in new tab", icon: <NewTabIcon />, run: () => router.history.push(chatPath(chat.id), { newChatTab: true }) }, ...chatItems(chat, active), ...(person ? personItems(person, actions, { friendOnly: true }) : [])])}
      title={chat.title || "Unknown"}
      leading={<ChatAvatar chat={chat} />}
      subtitle={subtitle}
      active={active}
      unread={chat.unread}
      action={going && chat.groupCall && !chat.left ? <JoinCall chat={chat} /> : undefined}
      trailing={
        <span className="flex flex-col items-end gap-1 self-start pt-0.5">
          <span className="flex items-center gap-1">
            {chat.mutedUntil && <BellOff className="size-3 text-faint" aria-label={mutedText(chat.mutedUntil)} data-tooltip={mutedText(chat.mutedUntil)} />}
            {last && <span className="text-[11px] text-faint">{shortTime(last.sentAt)}</span>}
          </span>
          {chat.kind === "group" && (
            <span
              className="flex items-center gap-0.5 rounded-md bg-surface-2 px-1 text-[10.5px] text-faint"
              data-tooltip={`${chat.members.length + 1} people`}
            >
              <Users className="size-2.5" />
              {chat.members.length + 1}
            </span>
          )}
        </span>
      }
      onClick={onClick}
    />
    </>
  );
}

/** Starts a new group. Friends are added from the Friends page. */
function NewGroupButton({ onClick }: { onClick: () => void }) {
  return (
    <motion.button
      type="button"
      whileTap={{ scale: 0.97 }}
      onClick={onClick}
      className="flex h-9 w-full items-center gap-2.5 rounded-[10px] px-2 text-[13.5px] text-muted transition-colors hover:bg-hover hover:text-fg"
    >
      <span className="flex size-6 items-center justify-center rounded-lg bg-surface-2">
        <Plus className="size-3.5" />
      </span>
      New group
    </motion.button>
  );
}

type Filter = "all" | "people" | "groups";
const FILTER_KEY = "selfchat.chatFilter";
const COLLAPSED_KEY = "selfchat.collapsedSections";

function load<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}
function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Only a convenience.
  }
}

function ChatList() {
  const chats = useChats();
  const navigate = useNavigate();
  const setFriendsOpen = useUi((s) => s.setFriendsOpen);
  const open = useUi((s) => s.open);
  const active = useParams({ strict: false }).chatId;
  const narrow = useNarrow();
  const width = usePaneWidth("chats", 280, 220, 460);
  const [filter, setFilterState] = useState<Filter>(() => load(FILTER_KEY, "all"));
  const [collapsed, setCollapsed] = useState<string[]>(() => load(COLLAPSED_KEY, []));
  const setFilter = (f: Filter) => {
    setFilterState(f);
    save(FILTER_KEY, f);
  };
  const toggle = (id: string) =>
    setCollapsed((c) => {
      const next = c.includes(id) ? c.filter((x) => x !== id) : [...c, id];
      save(COLLAPSED_KEY, next);
      return next;
    });

  const requests = (chats.data ?? []).filter((c) => c.request);
  const invites = (chats.data ?? []).filter((c) => c.invitedBy);
  const waiting = requests.length + invites.length;
  // Requests and invites wait on the Friends page, and closed chats stay off
  // the list, unless you're reading one.
  const all = (chats.data ?? []).filter((c) => !c.invitedBy && ((!c.request && !c.closed) || c.id === active));
  const groups = all.filter((c) => c.kind === "group");
  const people = all.filter((c) => c.kind !== "group");
  const row = (c: ChatSummary) => (
    <ChatRow
      key={c.id}
      chat={c}
      active={c.id === active}
      onClick={() => navigate({ to: "/direct/$chatId", params: { chatId: c.id } })}
    />
  );

  return (
    <>
    <Pane className="w-[280px] shrink-0 max-md:w-full" style={narrow ? undefined : { width: width.width }}>
      {/* The title bar already says Direct messages; this row is for starting things. */}
      {/* px-2 like the list below, so the button lines up with its rows. */}
      <PaneHeader className="px-2">
        <NewGroupButton onClick={() => open("newGroup")} />
      </PaneHeader>
      <div className="flex-1 overflow-y-auto p-2">
        <RoomRow
          title="Friends"
          subtitle={waiting > 0 ? requestsLabel(requests.length, invites.length) : undefined}
          unread={waiting}
          leading={<span className="flex size-9 items-center justify-center rounded-[12px] bg-surface-2 text-muted"><Users className="size-4" /></span>}
          active={!active}
          onClick={() => {
            setFriendsOpen(true);
            void navigate({ to: "/direct" });
          }}
        />

        {all.length > 0 && (
          <div role="tablist" aria-label="Show" className="mx-1 mt-2 mb-1 flex gap-1 rounded-xl bg-surface p-1">
            {(
              [
                ["all", "All", all],
                ["people", "Direct messages", people],
                ["groups", "Groups", groups],
              ] as const
            ).map(([id, label, list]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={filter === id}
                onClick={() => setFilter(id)}
                className={cn(
                  "relative isolate flex flex-auto items-center justify-center gap-1.5 rounded-lg px-2 py-1 text-[12.5px] whitespace-nowrap transition-colors",
                  filter === id ? "font-medium text-fg" : "text-muted hover:text-fg",
                )}
              >
                {filter === id && (
                  <motion.span layoutId="chat-filter" transition={spring.snappy} className="absolute inset-0 -z-10 rounded-lg bg-surface-2 shadow-sm" />
                )}
                {label}
                <span className="text-[11px] text-faint">{list.length}</span>
              </button>
            ))}
          </div>
        )}

        {all.length === 0 && (
          <div className="px-3 py-8 text-center">
            <p className="text-muted">No chats yet.</p>
            <Button variant="link" className="mt-1" onClick={() => open("addFriend")}>
              Add a friend
            </Button>
          </div>
        )}

        {filter === "all" ? (
          <>
            {groups.length > 0 && (
              <Section
                id="groups"
                title="Groups"
                icon={<Users className="size-3.5" />}
                chats={groups}
                collapsed={collapsed.includes("groups")}
                onToggle={() => toggle("groups")}
                action={
                  <button
                    type="button"
                    aria-label="New group"
                    data-tooltip="New group"
                    onClick={() => open("newGroup")}
                    className="rounded-md p-0.5 text-faint opacity-0 group-hover/section:opacity-100 hover:bg-hover hover:text-fg focus-visible:opacity-100"
                  >
                    <Plus className="size-3.5" />
                  </button>
                }
              >
                {groups.map(row)}
              </Section>
            )}
            {people.length > 0 && (
              <Section
                id="people"
                title="Direct messages"
                icon={<MessageCircle className="size-3.5" />}
                chats={people}
                collapsed={collapsed.includes("people")}
                onToggle={() => toggle("people")}
              >
                {people.map(row)}
              </Section>
            )}
          </>
        ) : (
          <div className="mt-1 flex flex-col gap-0.5">
            {(filter === "groups" ? groups : people).map(row)}
            {(filter === "groups" ? groups : people).length === 0 && (
              <div className="px-3 py-6 text-center text-[13px] text-muted">
                {filter === "groups" ? (
                  <>
                    No groups yet.
                    <Button variant="link" className="mt-1 block w-full" onClick={() => open("newGroup")}>
                      New group
                    </Button>
                  </>
                ) : (
                  "No direct messages yet."
                )}
              </div>
            )}
          </div>
        )}
      </div>
      <FilesArriving />
      <CallDock />
      <MeCard />
    </Pane>
    {!narrow && <PaneResizeHandle label="Chat list width" pane={width} />}
    </>
  );
}

/** A collapsible part of the chat list, with its unread count when closed. */
function Section({
  id,
  title,
  icon,
  chats,
  collapsed,
  onToggle,
  action,
  children,
}: {
  id: string;
  title: string;
  icon: React.ReactNode;
  chats: ChatSummary[];
  collapsed: boolean;
  onToggle: () => void;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const unread = chats.reduce((n, c) => n + c.unread, 0);
  return (
    <section className="group/section mt-2" aria-labelledby={`section-${id}`}>
      <div className="flex items-center gap-1 px-1.5 py-1">
        <button
          type="button"
          id={`section-${id}`}
          aria-expanded={!collapsed}
          onClick={onToggle}
          className="flex flex-1 items-center gap-1.5 text-left text-[11.5px] font-semibold tracking-wide text-faint uppercase hover:text-muted"
        >
          <motion.span animate={{ rotate: collapsed ? -90 : 0 }} transition={spring.snappy} className="flex">
            <ChevronDown className="size-3.5" />
          </motion.span>
          {icon}
          {title}
          <span className="font-normal">{chats.length}</span>
          {collapsed && unread > 0 && (
            <span className="ml-auto min-w-5 rounded-full bg-volt px-1.5 text-center text-[11px] font-semibold text-on-volt normal-case">
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </button>
        {action}
      </div>
      <AnimatePresence initial={false}>
        {!collapsed && (
          <motion.div key="body" {...collapse} className="flex flex-col gap-0.5 overflow-hidden">
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}
