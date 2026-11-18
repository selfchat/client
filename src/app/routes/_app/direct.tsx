import { Link, Outlet, createFileRoute, useNavigate, useParams } from "@tanstack/react-router";
import { UserPlus } from "lucide-react";
import { Avatar, Button, Pane, PaneHeader, RoomRow, StatusDot } from "@selfchat/ui";
import { useAppState, useChats } from "../../core/queries";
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

function ChatList() {
  const chats = useChats();
  const navigate = useNavigate();
  const open = useUi((s) => s.open);
  const active = useParams({ strict: false }).chatId;

  return (
    <Pane className="w-[280px] shrink-0">
      <PaneHeader className="justify-between">
        <h2 className="font-display text-[15px] font-semibold tracking-tight">Direct</h2>
        <Button variant="ghost" size="icon-sm" aria-label="Add a friend" title="Add a friend" onClick={() => open("addFriend")}>
          <UserPlus />
        </Button>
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
          {chats.data?.map((c) => {
            const other = c.members[0];
            const last = c.lastMessage;
            return (
              <RoomRow
                key={c.id}
                title={c.title || "Unknown"}
                avatar={other ? { name: other.name, color: other.color } : { name: "?", color: "#6c7168" }}
                subtitle={last ? `${last.mine ? "You: " : ""}${last.body}` : "Say hello"}
                active={c.id === active}
                unread={c.unread}
                trailing={
                  last && <span className="self-start pt-0.5 text-[11px] text-faint">{shortTime(last.sentAt)}</span>
                }
                onClick={() => navigate({ to: "/direct/$chatId", params: { chatId: c.id } })}
              />
            );
          })}
        </div>
      </div>
      <MeCard />
    </Pane>
  );
}

function MeCard() {
  const state = useAppState().data;
  if (!state?.profile) return null;
  const node = state.settings.personalNode;
  return (
    <Link
      to="/settings"
      className="flex items-center gap-2.5 border-t border-line px-3 py-2.5 hover:bg-hover"
    >
      <Avatar name={state.profile.name} color={state.profile.color} size="sm" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium">{state.profile.name}</span>
        <span className="flex items-center gap-1.5 text-[11.5px] text-faint">
          <StatusDot state={node ? "ok" : "idle"} />
          {node ? "Personal node on" : "No personal node"}
        </span>
      </span>
    </Link>
  );
}
