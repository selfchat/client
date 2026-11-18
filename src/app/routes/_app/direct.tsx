import { Outlet, createFileRoute, useNavigate, useParams } from "@tanstack/react-router";
import { UserPlus, Users } from "lucide-react";
import { Avatar, Button, GroupAvatar, Pane, PaneHeader, RoomRow, StatusIcon } from "@selfchat/ui";
import type { ChatSummary } from "../../core/api";
import { useChats, useTyping } from "../../core/queries";
import { MeCard } from "../../components/status-menu";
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
  return (
    <Avatar
      name={other?.name ?? "?"}
      color={other?.color ?? "#6c7168"}
      src={other?.avatar}
      size={size}
      status={other && other.presence !== "offline" ? other.presence : undefined}
    />
  );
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

function ChatRow({ chat, active, onClick }: { chat: ChatSummary; active: boolean; onClick: () => void }) {
  const typing = useTyping(chat.id).data ?? [];
  const last = chat.lastMessage;
  const subtitle =
    typing.length > 0 ? (
      <span className="text-volt-text">
        {chat.kind === "group" ? `${typing[0]} is typing…` : "typing…"}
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
    <RoomRow
      title={chat.title || "Unknown"}
      leading={<ChatAvatar chat={chat} />}
      subtitle={subtitle}
      active={active}
      unread={chat.unread}
      trailing={last && <span className="self-start pt-0.5 text-[11px] text-faint">{shortTime(last.sentAt)}</span>}
      onClick={onClick}
    />
  );
}

function ChatList() {
  const chats = useChats();
  const navigate = useNavigate();
  const open = useUi((s) => s.open);
  const active = useParams({ strict: false }).chatId;

  return (
    <Pane className="w-[280px] shrink-0">
      <PaneHeader className="justify-between">
        <h2 className="font-display text-[15px] font-semibold tracking-tight">Direct messages</h2>
        <div className="flex gap-0.5">
          <Button variant="ghost" size="icon-sm" aria-label="New group" data-tooltip="New group" data-tooltip-side="bottom" onClick={() => open("newGroup")}>
            <Users />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="Add a friend" data-tooltip="Add a friend" data-tooltip-side="bottom" onClick={() => open("addFriend")}>
            <UserPlus />
          </Button>
        </div>
      </PaneHeader>
      <div className="flex-1 overflow-y-auto p-2">
        <RoomRow
          title="Friends"
          leading={<span className="flex size-9 items-center justify-center rounded-[12px] bg-surface-2 text-muted"><Users className="size-4" /></span>}
          active={!active}
          onClick={() => navigate({ to: "/direct" })}
        />
        <div className="mx-2 my-2 h-px bg-line" />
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
            <ChatRow
              key={c.id}
              chat={c}
              active={c.id === active}
              onClick={() => navigate({ to: "/direct/$chatId", params: { chatId: c.id } })}
            />
          ))}
        </div>
      </div>
      <MeCard />
    </Pane>
  );
}
