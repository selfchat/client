import { Fragment, useEffect, useLayoutEffect, useRef } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { File, Lock, PanelRight, Phone, Pin, ShieldCheck, Video } from "lucide-react";
import { Avatar, Button, Composer, MessageItem, Pane, PaneHeader, Spinner } from "@selfchat/ui";
import { errorMessage, type ChatSummary, type Contact, type Message } from "../../../core/api";
import { useChats, useMarkRead, useMessages, useProfile, useSendMessage } from "../../../core/queries";
import { useUi } from "../../../core/ui-store";
import { clockTime, dayLabel, isSameDay, longDate } from "../../../lib/format";

export const Route = createFileRoute("/_app/direct/$chatId")({
  component: ChatScreen,
});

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
      {inspectorOpen && chat.members[0] && <Inspector contact={chat.members[0]} />}
    </>
  );
}

function ChatPane({ chat }: { chat: ChatSummary }) {
  const profile = useProfile();
  const messages = useMessages(chat.id);
  const send = useSendMessage(chat.id);
  const markRead = useMarkRead();
  const toggleInspector = useUi((s) => s.toggleInspector);
  const scroller = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const other = chat.members[0];
  const name = other?.name ?? chat.title;

  useEffect(() => {
    composer.current?.focus();
  }, [chat.id]);

  useEffect(() => {
    if (chat.unread > 0) markRead.mutate(chat.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.id, chat.unread]);

  // Stay pinned to the newest message.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.data?.length, chat.id]);

  const waiting = messages.data?.some((m) => m.mine && m.status === "waiting");

  return (
    <Pane className="min-w-0 flex-1">
      <PaneHeader>
        {other && <Avatar name={other.name} color={other.color} size="sm" />}
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-medium">{name}</h2>
          <p className="flex items-center gap-1 text-[11.5px] text-faint">
            <Lock className="size-3" /> End-to-end encrypted
          </p>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="Voice call" title="Calls arrive in a later update" disabled>
          <Phone />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Video call" title="Calls arrive in a later update" disabled>
          <Video />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Show details" title="Show details" onClick={toggleInspector}>
          <PanelRight />
        </Button>
      </PaneHeader>

      <div ref={scroller} className="flex-1 overflow-y-auto py-3">
        <ChatStart name={name} />
        {messages.data && profile && <MessageList messages={messages.data} me={profile} other={other} />}
      </div>

      <Composer
        ref={composer}
        placeholder={`Message ${name}`}
        onSend={(body) => send.mutate(body)}
        footer={
          send.error ? (
            <span className="text-danger">{errorMessage(send.error)}</span>
          ) : waiting ? (
            `Messages wait in your outbox until ${name} is online.`
          ) : undefined
        }
      />
    </Pane>
  );
}

function ChatStart({ name }: { name: string }) {
  return (
    <div className="mx-4 mb-4 flex items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3">
      <span className="flex size-8 items-center justify-center rounded-lg bg-volt-soft text-volt-text">
        <Lock className="size-4" />
      </span>
      <p className="text-[13px] text-muted">
        <span className="font-medium text-fg">End-to-end encrypted.</span> Only you and {name} can read these
        messages.
      </p>
    </div>
  );
}

function MessageList({
  messages,
  me,
  other,
}: {
  messages: Message[];
  me: { name: string; color: string };
  other?: Contact;
}) {
  return (
    <>
      {messages.map((m, i) => {
        const prev = messages[i - 1];
        const newDay = !prev || !isSameDay(prev.sentAt, m.sentAt);
        const continued = !newDay && prev?.authorId === m.authorId && m.sentAt - prev.sentAt < GROUP_MS;
        const author = m.mine ? me : (other ?? { name: "Unknown", color: "#6c7168" });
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

function Inspector({ contact }: { contact: Contact }) {
  return (
    <Pane className="w-[300px] shrink-0">
      <div className="flex flex-col items-center border-b border-line px-5 pt-8 pb-6 text-center">
        <Avatar name={contact.name} color={contact.color} size="xl" />
        <h3 className="mt-3 font-display text-lg font-semibold tracking-tight">{contact.name}</h3>
        <p className="text-[12.5px] text-faint">Friends since {longDate(contact.addedAt)}</p>
      </div>
      <div className="flex-1 overflow-y-auto">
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
        <InspectorSection icon={<Pin />} title="Pinned" empty="Nothing pinned yet" />
        <InspectorSection icon={<File />} title="Files" empty="Photos, videos and files arrive in a later update" />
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
