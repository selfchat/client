import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { File, Lock, LogOut, PanelRight, Pencil, Phone, Pin, ShieldCheck, UserMinus, UserPlus, Video } from "lucide-react";
import { Avatar, Button, Composer, Input, MessageItem, Pane, PaneHeader, Spinner, TypingLine } from "@selfchat/ui";
import { EmojiButton } from "../../../components/emoji-button";
import { api, errorMessage, type ChatSummary, type Contact, type Message } from "../../../core/api";
import {
  useAppState,
  useChats,
  useMarkRead,
  useMessages,
  useProfile,
  useRemoveFromGroup,
  useRenameGroup,
  useSendMessage,
  useTyping,
} from "../../../core/queries";
import { useUi } from "../../../core/ui-store";
import { clockTime, dayLabel, isSameDay, longDate } from "../../../lib/format";
import { ChatAvatar } from "../direct";

export const Route = createFileRoute("/_app/direct/$chatId")({
  component: ChatScreen,
});

const PRESENCE_TEXT = { online: "Online", away: "Away", busy: "Do not disturb", offline: "Offline" } as const;

// Messages from the same person within this gap are grouped.
const GROUP_MS = 5 * 60 * 1000;

function ChatScreen() {
  const { chatId } = Route.useParams();
  const chat = useChats().data?.find((c) => c.id === chatId);
  const inspectorOpen = useUi((s) => s.inspectorOpen);

  if (!chat) {
    return (
      <Pane className="flex-1 items-center justify-center">
        <Spinner />
      </Pane>
    );
  }
  return (
    <>
      <ChatPane chat={chat} />
      {inspectorOpen &&
        (chat.kind === "group" ? <GroupInspector chat={chat} /> : chat.members[0] && <PersonInspector contact={chat.members[0]} />)}
    </>
  );
}

function ChatPane({ chat }: { chat: ChatSummary }) {
  const profile = useProfile();
  const messages = useMessages(chat.id);
  const send = useSendMessage(chat.id);
  const markRead = useMarkRead();
  const typing = useTyping(chat.id).data ?? [];
  const toggleInspector = useUi((s) => s.toggleInspector);
  const scroller = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const group = chat.kind === "group";
  const name = group ? chat.title : (chat.members[0]?.name ?? chat.title);

  useEffect(() => {
    composer.current?.focus();
  }, [chat.id]);

  // Reading a chat clears its unread count and tells the others.
  useEffect(() => {
    if (chat.unread > 0 && document.hasFocus()) markRead.mutate(chat.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.id, chat.unread]);
  useEffect(() => {
    const onFocus = () => markRead.mutate(chat.id);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.id]);

  // Stay pinned to the newest message.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.data?.length, chat.id]);

  const waiting = messages.data?.some((m) => m.mine && m.status === "waiting");

  return (
    <Pane className="min-w-0 flex-1">
      <PaneHeader>
        <ChatAvatar chat={chat} size="sm" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-medium">{name}</h2>
          <p className="flex items-center gap-1 text-[11.5px] text-faint">
            {!group && chat.members[0] && (
              <>
                {PRESENCE_TEXT[chat.members[0].presence]}
                <span aria-hidden>·</span>
              </>
            )}
            <Lock className="size-3" />
            {chat.ready ? "End-to-end encrypted" : "Setting up encryption"}
            {group && ` · ${chat.members.length + 1} people`}
          </p>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="Voice call" data-tooltip="Voice calls arrive in a later update" data-tooltip-side="bottom" disabled>
          <Phone />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Video call" data-tooltip="Video calls arrive in a later update" data-tooltip-side="bottom" disabled>
          <Video />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Show details" data-tooltip="Show details" data-tooltip-side="bottom" onClick={toggleInspector}>
          <PanelRight />
        </Button>
      </PaneHeader>

      <div ref={scroller} className="flex-1 overflow-y-auto py-3">
        <ChatStart chat={chat} name={name} />
        {messages.data && profile && <MessageList messages={messages.data} me={profile} chat={chat} />}
      </div>

      <TypingLine names={typing} />
      {chat.left ? (
        <div className="m-4 flex items-center gap-2 rounded-xl border border-line bg-surface px-4 py-3 text-[13px] text-muted">
          <LogOut className="size-4" /> You were removed from this group. You can still read what was said.
        </div>
      ) : (
        <Composer
          ref={composer}
          placeholder={`Message ${name}`}
          onSend={(body) => send.mutate({ body })}
          onTyping={(t) => void api.setTyping(chat.id, t).catch(() => {})}
          tools={(insert) => <EmojiButton onPick={insert} />}
          footer={
            send.error ? (
              <span className="text-danger">{errorMessage(send.error)}</span>
            ) : !chat.ready ? (
              group
                ? "Messages send as soon as someone in the group is online."
                : `Messages send as soon as ${name}'s device is online.`
            ) : waiting ? (
              group ? "Waiting for the others to come online." : `Waiting for ${name} to come online.`
            ) : undefined
          }
        />
      )}
    </Pane>
  );
}

function ChatStart({ chat, name }: { chat: ChatSummary; name: string }) {
  const who = chat.kind === "group" ? "the people in this group" : name;
  return (
    <div className="mx-4 mb-4 flex items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-volt-soft text-volt-text">
        <Lock className="size-4" />
      </span>
      <p className="text-[13px] text-muted">
        <span className="font-medium text-fg">End-to-end encrypted.</span> Only you and {who} can read these messages.
        {!chat.ready && " Encryption is set up the first time their device is online."}
      </p>
    </div>
  );
}

function MessageList({
  messages,
  me,
  chat,
}: {
  messages: Message[];
  me: { name: string; color: string; avatar?: string | null };
  chat: ChatSummary;
}) {
  const people = new Map(chat.members.map((m) => [m.identityId, m]));
  return (
    <>
      {messages.map((m, i) => {
        const prev = messages[i - 1];
        const newDay = !prev || !isSameDay(prev.sentAt, m.sentAt);
        const continued =
          !newDay && prev?.authorId === m.authorId && prev.mine === m.mine && m.sentAt - prev.sentAt < GROUP_MS;
        const author = m.mine ? me : (people.get(m.authorId) ?? { name: "Someone", color: "#6c7168", avatar: null });
        // Only the last of your messages in a run shows its status.
        const next = messages[i + 1];
        const showStatus = m.mine && (!next || !next.mine || next.status !== m.status);
        return (
          <Fragment key={m.id}>
            {newDay && (
              <div className="my-3 flex items-center gap-3 px-4 text-[11.5px] text-faint">
                <span className="h-px flex-1 bg-line" />
                {dayLabel(m.sentAt)}
                <span className="h-px flex-1 bg-line" />
              </div>
            )}
            <MessageItem
              author={author.name}
              color={author.color}
              avatar={author.avatar}
              time={clockTime(m.sentAt)}
              body={m.body}
              continued={continued}
              status={showStatus ? m.status : undefined}
            />
          </Fragment>
        );
      })}
    </>
  );
}

function PersonInspector({ contact }: { contact: Contact }) {
  return (
    <Pane className="w-[300px] shrink-0">
      <div className="flex flex-col items-center border-b border-line px-5 pt-8 pb-6 text-center">
        <Avatar name={contact.name} color={contact.color} src={contact.avatar} size="xl" />
        <h3 className="mt-3 font-display text-lg font-semibold tracking-tight">{contact.name}</h3>
        <p className="text-[12.5px] text-faint">Friends since {longDate(contact.addedAt)}</p>
      </div>
      <div className="flex-1 overflow-y-auto">
        <SafetyCode contact={contact} />
        <InspectorSection icon={<Pin />} title="Pinned" empty="Nothing pinned yet" />
        <InspectorSection icon={<File />} title="Files" empty="Photos, videos and files arrive in a later update" />
      </div>
    </Pane>
  );
}

function SafetyCode({ contact }: { contact: Contact }) {
  return (
    <section className="border-b border-line px-5 py-4">
      <h4 className="flex items-center gap-1.5 text-[13px] font-medium">
        <ShieldCheck className="size-4 text-volt-text" /> Safety code
      </h4>
      <p data-selectable className="mt-2 grid grid-cols-4 gap-x-2 gap-y-1 font-mono text-[12.5px] text-muted">
        {contact.safetyCode.split(" ").map((g, i) => (
          <span key={i}>{g}</span>
        ))}
      </p>
      <p className="mt-2.5 text-[12.5px] leading-relaxed text-faint">
        Compare this with {contact.name} in person or on a call. If it matches, nobody is in the middle.
      </p>
    </section>
  );
}

function GroupInspector({ chat }: { chat: ChatSummary }) {
  const profile = useAppState().data?.profile;
  const remove = useRemoveFromGroup();
  const rename = useRenameGroup();
  const open = useUi((s) => s.open);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(chat.title);
  useEffect(() => setTitle(chat.title), [chat.title]);

  return (
    <Pane className="w-[300px] shrink-0">
      <div className="flex flex-col items-center border-b border-line px-5 pt-8 pb-6 text-center">
        <ChatAvatar chat={chat} size="xl" />
        {editing ? (
          <form
            className="mt-3 flex w-full gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              rename.mutate({ chatId: chat.id, title });
              setEditing(false);
            }}
          >
            <Input autoFocus maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} className="h-8" />
            <Button size="sm" variant="primary" type="submit">
              Save
            </Button>
          </form>
        ) : (
          <h3 className="mt-3 flex items-center gap-1.5 font-display text-lg font-semibold tracking-tight">
            {chat.title}
            {!chat.left && (
              <button
                type="button"
                aria-label="Rename group"
                data-tooltip="Rename group"
                onClick={() => setEditing(true)}
                className="rounded-md p-1 text-faint hover:bg-hover hover:text-fg"
              >
                <Pencil className="size-3.5" />
              </button>
            )}
          </h3>
        )}
        <p className="text-[12.5px] text-faint">{chat.members.length + 1} people</p>
      </div>
      <div className="flex-1 overflow-y-auto">
        <section className="border-b border-line px-3 py-3">
          <div className="flex items-center justify-between px-2 pb-1.5">
            <h4 className="text-[13px] font-medium">People</h4>
            {!chat.left && (
              <Button size="sm" variant="ghost" onClick={() => open("addPeople", chat.id)}>
                <UserPlus /> Add
              </Button>
            )}
          </div>
          {profile && (
            <div className="flex items-center gap-2.5 px-2 py-1.5">
              <Avatar name={profile.name} color={profile.color} src={profile.avatar} size="sm" />
              <span className="flex-1 truncate text-[13.5px]">{profile.name} (you)</span>
            </div>
          )}
          {chat.members.map((m) => (
            <div key={m.identityId} className="group flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-hover">
              <Avatar name={m.name} color={m.color} src={m.avatar} size="sm" status={m.presence !== "offline" ? m.presence : undefined} />
              <span className="flex-1 truncate text-[13.5px]">{m.name}</span>
              {!chat.left && (
                <button
                  type="button"
                  aria-label={`Remove ${m.name}`}
                  data-tooltip={`Remove ${m.name}`}
                  data-tooltip-side="left"
                  onClick={() => remove.mutate({ chatId: chat.id, identity: m.identityId })}
                  className="rounded-md p-1 text-faint opacity-0 group-hover:opacity-100 hover:text-danger"
                >
                  <UserMinus className="size-4" />
                </button>
              )}
            </div>
          ))}
        </section>
        <InspectorSection icon={<Pin />} title="Pinned" empty="Nothing pinned yet" />
      </div>
    </Pane>
  );
}

function InspectorSection({ icon, title, empty }: { icon: React.ReactNode; title: string; empty: string }) {
  return (
    <section className="border-b border-line px-5 py-4">
      <h4 className="flex items-center gap-1.5 text-[13px] font-medium [&_svg]:size-4 [&_svg]:text-faint">
        {icon} {title}
      </h4>
      <p className="mt-1.5 text-[12.5px] text-faint">{empty}</p>
    </section>
  );
}
