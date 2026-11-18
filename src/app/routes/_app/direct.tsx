import { Link, Outlet, createFileRoute, useNavigate, useParams } from "@tanstack/react-router";
import { UserPlus, Users } from "lucide-react";
import { Avatar, Button, GroupAvatar, Pane, PaneHeader, RoomRow, StatusDot } from "@selfchat/ui";
import type { ChatSummary } from "../../core/api";
import { useAppState, useChats, useNetworkStatus } from "../../core/queries";
import { useUi } from "../../core/ui-store";
import { shortTime } from "../../lib/format";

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
  return <Avatar name={other?.name ?? "?"} color={other?.color ?? "#6c7168"} size={size} />;
}

function subtitleFor(chat: ChatSummary) {
  const last = chat.lastMessage;
  if (chat.left) return "You were removed";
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

function ChatList() {
  const chats = useChats();
  const navigate = useNavigate();
  const open = useUi((s) => s.open);
  const active = useParams({ strict: false }).chatId;

  return (
    <Pane className="w-[280px] shrink-0">
      <PaneHeader className="justify-between">
        <h2 className="font-display text-[15px] font-semibold tracking-tight">Direct</h2>
        <div className="flex gap-0.5">
          <Button variant="ghost" size="icon-sm" aria-label="New group" title="New group" onClick={() => open("newGroup")}>
            <Users />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="Add a friend" title="Add a friend" onClick={() => open("addFriend")}>
            <UserPlus />
          </Button>
        </div>
      </PaneHeader>
      <div className="flex-1 overflow-y-auto p-2">
        {chats.data?.length === 0 && (
          <div className="px-3 py-8 text-center">
            <p className="text-muted">No chats yet.</p>
            <Button variant="link" className="mt-1" onClick={() => open("addFriend")}>
              Add a friend
            </Button>
          </div>
        )}
        <div className="flex flex-col gap-0.5">
          {chats.data?.map((c) => (
            <RoomRow
              key={c.id}
              title={c.title || "Unknown"}
              leading={<ChatAvatar chat={c} />}
              subtitle={subtitleFor(c)}
              active={c.id === active}
              unread={c.unread}
              trailing={
                c.lastMessage && <span className="self-start pt-0.5 text-[11px] text-faint">{shortTime(c.lastMessage.sentAt)}</span>
              }
              onClick={() => navigate({ to: "/direct/$chatId", params: { chatId: c.id } })}
            />
          ))}
        </div>
      </div>
      <MeCard />
    </Pane>
  );
}

function MeCard() {
  const state = useAppState().data;
  const net = useNetworkStatus().data;
  if (!state?.profile) return null;
  const online = !!net?.online;
  const waiting = net?.outbox ?? 0;
  return (
    <Link to="/settings" hash="connection" className="flex items-center gap-2.5 border-t border-line px-3 py-2.5 hover:bg-hover">
      <Avatar name={state.profile.name} color={state.profile.color} size="sm" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium">{state.profile.name}</span>
        <span className="flex items-center gap-1.5 text-[11.5px] text-faint">
          <StatusDot state={!net?.started ? "idle" : online ? "ok" : "problem"} />
          {!net?.started
            ? "Connecting…"
            : online
              ? waiting > 0
                ? `Online · ${waiting} waiting to send`
                : "Online"
              : "Offline · messages will wait"}
        </span>
      </span>
    </Link>
  );
}
