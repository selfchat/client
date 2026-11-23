import { Outlet, createFileRoute, useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { BellOff, ChevronDown, MessageCircle, Plus, UserPlus, Users } from "lucide-react";
import { Avatar, Button, GroupAvatar, Pane, PaneHeader, RoomRow, StatusIcon, cn, collapse, popDown, spring } from "@selfchat/ui";
import type { ChatSummary } from "../../core/api";
import { useChats, useTyping } from "../../core/queries";
import { MeCard } from "../../components/status-menu";
import { personItems, useContextMenu, usePeopleActions } from "../../components/people";
import { mutedText, useChatItems } from "../../components/chat-actions";
import { useUi } from "../../core/ui-store";
import { hasDraft, useDrafts } from "../../core/drafts";
import { requestsLabel, shortTime } from "../../lib/format";

export const Route = createFileRoute("/_app/direct")({
  component: DirectLayout,
});

function DirectLayout() {
  return (
    <>
      <ChatList />
      <Outlet />
    </>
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

function subtitleFor(chat: ChatSummary) {
  const last = chat.lastMessage;
  if (chat.left) return "You were removed";
  if (last?.deleted) return "A message was deleted";
  if (last) {
    const who = last.mine
      ? "You: "
      : chat.kind === "group"
        ? `${chat.members.find((m) => m.identityId === last.authorId)?.name ?? "Someone"}: `
        : "";
    return `${who}${last.body}`;
  }
  if (!chat.ready) return "Setting up encryption…";
  return chat.kind === "group" ? `${chat.members.length + 1} people` : "Say hello";
}

function ChatRow({ chat, active, onClick }: { chat: ChatSummary; active: boolean; onClick: () => void }) {
  const typing = useTyping(chat.id).data ?? [];
  const actions = usePeopleActions();
  const menu = useContextMenu();
  const chatItems = useChatItems();
  const person = chat.kind === "direct" ? chat.members[0] : undefined;
  const last = chat.lastMessage;
  const draft = useDrafts((s) => s.drafts[chat.id]);
  const files = draft ? draft.files.length + draft.paths.length : 0;
  const subtitle =
    typing.length > 0 ? (
      <span className="text-volt-text">
        {chat.kind === "group" ? `${typing[0]} is typing…` : "typing…"}
      </span>
    ) : !active && hasDraft(draft) ? (
      <span className="truncate">
        <span className="font-medium text-danger">Draft:</span>{" "}
        {draft.text.trim() || (files === 1 ? "1 file" : `${files} files`)}
      </span>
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
      onContextMenu={(e) => menu.open(e, [...chatItems(chat, active), ...(person ? personItems(person, actions) : [])])}
      title={chat.title || "Unknown"}
      leading={<ChatAvatar chat={chat} />}
      subtitle={subtitle}
      active={active}
      unread={chat.unread}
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

/** One "+" for starting something: a friend or a group. */
function NewMenu({ onAddFriend, onNewGroup }: { onAddFriend: () => void; onNewGroup: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const items = [
    { icon: <UserPlus />, title: "Add a friend", detail: "With a 6-digit code or a link", run: onAddFriend },
    { icon: <Users />, title: "New group", detail: "Chat with a few friends at once", run: onNewGroup },
  ];
  return (
    <div ref={box} className="relative">
      <motion.button
        type="button"
        whileTap={{ scale: 0.92 }}
        aria-label="Start something new"
        aria-expanded={open}
        data-tooltip={open ? undefined : "New"}
        data-tooltip-side="bottom"
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "flex size-7 items-center justify-center rounded-lg transition-colors",
          open ? "bg-volt text-[#141514]" : "bg-surface-2 text-muted hover:bg-volt hover:text-[#141514]",
        )}
      >
        <motion.span animate={{ rotate: open ? 45 : 0 }} transition={spring.snappy} className="flex">
          <Plus className="size-4" />
        </motion.span>
      </motion.button>
      <AnimatePresence>
        {open && (
          <motion.div
            {...popDown}
            style={{ transformOrigin: "top right" }}
            role="menu"
            className="absolute top-full right-0 z-30 mt-1.5 w-64 rounded-xl border border-line bg-surface p-1 shadow-pane"
          >
            {items.map((it) => (
              <button
                key={it.title}
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  it.run();
                }}
                className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left hover:bg-hover"
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-muted [&_svg]:size-4">
                  {it.icon}
                </span>
                <span className="min-w-0">
                  <span className="block text-[13.5px] font-medium">{it.title}</span>
                  <span className="block text-[12px] text-faint">{it.detail}</span>
                </span>
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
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
  const open = useUi((s) => s.open);
  const active = useParams({ strict: false }).chatId;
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
    <Pane className="w-[280px] shrink-0">
      <PaneHeader className="justify-between">
        <h2 className="font-display text-[15px] font-semibold tracking-tight">Direct messages</h2>
        <NewMenu onAddFriend={() => open("addFriend")} onNewGroup={() => open("newGroup")} />
      </PaneHeader>
      <div className="flex-1 overflow-y-auto p-2">
        <RoomRow
          title="Friends"
          subtitle={waiting > 0 ? requestsLabel(requests.length, invites.length) : undefined}
          unread={waiting}
          leading={<span className="flex size-9 items-center justify-center rounded-[12px] bg-surface-2 text-muted"><Users className="size-4" /></span>}
          active={!active}
          onClick={() => navigate({ to: "/direct" })}
        />

        {all.length > 0 && (
          <div role="tablist" aria-label="Show" className="mx-1 mt-2 mb-1 flex gap-1 rounded-xl bg-surface p-1">
            {(
              [
                ["all", "All", all],
                ["people", "People", people],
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
                  "relative isolate flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1 text-[12.5px] transition-colors",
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
                title="People"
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
                  "No chats with friends yet."
                )}
              </div>
            )}
          </div>
        )}
      </div>
      <MeCard />
    </Pane>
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
