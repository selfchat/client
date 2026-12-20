import { useMenuPosition } from "@selfchat/ui";
import { sharedCommunities, useCommunities } from "../../../core/communities";
import { useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Crown, MoreHorizontal, Search, File, FileText, SlidersHorizontal, Lock, LogOut, PanelRight, PanelRightClose, Pencil, Phone, Pin, ShieldCheck, Ban, Trash2, UserMinus, UserPlus, Video, X } from "@selfchat/ui/icons";
import { AnimatePresence, motion } from "motion/react";
import { Avatar, Button, Checkbox, Composer, Dialog, Input, Pane, PaneHeader, Shimmer, Spinner, Switch, TypingLine, cn, collapse, sidePanel, fade, popDown, type Mentionable } from "@selfchat/ui";
import { useGifsAvailable } from "../../../components/gif-button";
import { ExpressionButtons } from "../../../components/expression-buttons";
import { livePieces } from "../../../lib/live-format";
import { composerEmoji } from "../../../lib/emoji";
import { mentionsIn, type Person } from "../../../components/message";
import { ForwardDialog } from "../../../components/forward-dialog";
import { MessageInfoDialog } from "../../../components/message-info";
import { personItems, useContextMenu, usePeopleActions, type MenuItem } from "../../../components/people";
import { DoingPanel, PlayingLine } from "../../../components/member-doing";
import { PresenceLabel } from "../../../components/presence-label";
import { useProfileTrigger } from "../../../components/profile-card";
import { statusText } from "../../../components/custom-status";
import { api, errorMessage, type ChatPath, type ChatSummary, type Contact, type GifInfo, type Message } from "../../../core/api";
import { addLinkPreview, downloadLinkFile, mediaLink } from "../../../lib/link-preview";
import { formatSize } from "../../../lib/images";
import {
  hasOlder,
  useAppState,
  useChats,
  useLoadOlder,
  useMarkRead,
  useMessages,
  forgetHistory,
  usePinMessage,
  usePinned,
  useProfile,
  useRemoveFromGroup,
  useRenameGroup,
  useSendMessage,
  useSetGroupGrant,
  useTransferGroup,
  useTyping,
  useCall,
  useChatPath,
} from "../../../core/queries";
import { useUi } from "../../../core/ui-store";
import { useNarrow } from "../../../lib/narrow";
import { useDraft, useDrafts } from "../../../core/drafts";
import { longDate } from "../../../lib/format";
import { BackToChats, ChatAvatar, endedText } from "../direct";
import { groupEnd, useChatItems } from "../../../components/chat-actions";
import { ChatSearch } from "../../../components/search";
import { FriendHoldsMine } from "../../../components/mailbox-friends";
import { ChatCall } from "../../../components/call-stage";
import { JoinCall, startCall } from "../../../components/call";
import { CAN_DO_VIDEO } from "../../../lib/video-codec";
import { MessageList } from "../../../components/message-list";
import { WallpaperArea } from "../../../components/wallpaper";
import { JumpToLatest, useChatScroll } from "../../../components/chat-scroll";
import { PinnedList, PinsButton } from "../../../components/pinned";
import { AttachButton, ComposerAbove, DropOverlay, gifFile, useOutgoingFiles } from "../../../components/outgoing-files";
import { menuAtButton } from "../../../lib/menu-point";

/** How messages reach the others in a chat, for its header. */
type MessageRoute = "direct" | "connecting" | "relay" | "mailbox";

const ROUTE_LABEL: Record<MessageRoute, string> = {
  direct: "Direct",
  connecting: "Connecting directly…",
  relay: "Through a relay",
  mailbox: "Through their mailbox",
};

/** The header's tooltip for how messages reach them. */
function routeText(route: MessageRoute, path: ChatPath | null, group: boolean, name: string): string {
  const rtt = path?.rttMs != null ? ` Round trip ${path.rttMs} ms.` : "";
  const them = group ? "the others" : name;
  if (route === "direct") return `Messages go straight between your devices${group ? " and theirs" : ""}, with nothing in between.${rtt}`;
  if (route === "connecting")
    return `Finding the most direct way to ${them}. Messages already go through meanwhile, end-to-end encrypted, by way of a relay that can't read them.`;
  if (route === "relay")
    return `Your devices can't reach ${group ? "some of theirs" : `${name}'s`} directly on these networks (common on mobile data and some routers), so a relay passes messages on. They stay end-to-end encrypted: the relay can't read them.${rtt}`;
  return `Your device can't connect to ${them} right now, so messages wait on their mailbox until their app collects them.`;
}

/** How long a message may wait before the chat says who it's waiting for. */
const WAITING_NOTICE_AFTER_MS = 5000;

/**
 * Whether a message has waited past `after` ms since `since`: one timer to
 * the moment it has, rather than a tick every second (which drew the whole
 * chat again each time).
 */
function useWaitedPast(since: number, after: number) {
  const [past, setPast] = useState(false);
  useEffect(() => {
    if (!Number.isFinite(since)) return setPast(false);
    const left = since + after - Date.now();
    if (left <= 0) return setPast(true);
    setPast(false);
    const t = setTimeout(() => setPast(true), left);
    return () => clearTimeout(t);
  }, [since, after]);
  return past;
}

export const Route = createFileRoute("/_app/direct/$chatId")({
  component: ChatScreen,
});


const details = sidePanel(300);

function ChatScreen() {
  const { chatId } = Route.useParams();
  const chat = useChats().data?.find((c) => c.id === chatId);
  const inspectorOpen = useUi((s) => s.inspectorOpen);
  // Opening a closed chat (from your friends or the switcher) puts it back on the list.
  const closed = chat?.closed;
  const setLastChat = useUi((s) => s.setLastChat);
  useEffect(() => setLastChat(chatId), [chatId, setLastChat]);
  useEffect(() => {
    if (closed) void api.closeChat(chatId, false).catch(() => {});
  }, [chatId, closed]);

  if (!chat) {
    return (
      <Pane main className="flex-1 items-center justify-center">
        <Spinner />
      </Pane>
    );
  }
  // A group from someone who isn't your friend: only its name and people
  // show until you join.
  if (chat.invitedBy) return <InvitePane chat={chat} />;
  return (
    <>
      <ChatPane chat={chat} />
      <AnimatePresence initial={false}>
        {inspectorOpen && (
          // In a mid-sized window the chat keeps its room and the details
          // float over its right edge; wider, they sit beside it. On a phone
          // they cover the screen instead, and close back to the chat.
          <motion.div
            key="details"
            {...details.panel}
            className="flex shrink-0 overflow-hidden md:max-[1040px]:fixed md:max-[1040px]:top-[52px] md:max-[1040px]:right-2 md:max-[1040px]:bottom-2 md:max-[1040px]:z-30 md:max-[1040px]:rounded-pane md:max-[1040px]:shadow-pop max-md:fixed max-md:inset-0 max-md:z-40 max-md:w-full! max-md:bg-ground max-md:p-2"
          >
            <motion.div {...details.content} className="flex w-[300px] shrink-0 max-md:w-full">
              {chat.kind === "group" ? <GroupInspector chat={chat} /> : chat.members[0] && <PersonInspector contact={chat.members[0]} />}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

function ChatPane({ chat }: { chat: ChatSummary }) {
  const profile = useProfile();
  const messages = useMessages(chat.id);
  // Leaving a chat lets go of the older messages scrolled back to.
  useEffect(() => () => forgetHistory(chat.id), [chat.id]);
  const send = useSendMessage(chat.id);
  const gifs = useGifsAvailable();
  const markRead = useMarkRead();
  const typing = useTyping(chat.id).data ?? [];
  const toggleInspector = useUi((s) => s.toggleInspector);
  const inspectorOpen = useUi((s) => s.inspectorOpen);
  const chatItems = useChatItems();
  const chatMenu = useContextMenu();
  // On a phone the bar keeps the calls; search, pins and details move into More.
  const narrow = useNarrow();
  const showPins = useUi((s) => s.showPins);
  const composer = useRef<HTMLTextAreaElement>(null);
  const group = chat.kind === "group";
  const path = useChatPath(chat.id).data ?? null;
  const inCall = !!useCall().data;
  const canCall = chat.ready && !chat.left;
  const name = group ? chat.title : (chat.members[0]?.name ?? chat.title);
  // The reply and files waiting to go belong to the chat's draft, so they
  // stay when you switch chats.
  const draft = useDraft(chat.id);
  const updateDraft = useDrafts((s) => s.update);
  const replyTo = draft.replyTo;
  const setReplyTo = (m: Message | null) => updateDraft(chat.id, { replyTo: m });
  const outgoing = useOutgoingFiles(chat.id, composer);
  const files = outgoing.files;
  const [editing, setEditing] = useState<string | null>(null);
  const [forwarding, setForwarding] = useState<Message | null>(null);
  const [infoFor, setInfoFor] = useState<Message | null>(null);

  const people = useMemo(() => {
    const map = new Map<string, Person>(chat.members.map((m) => [m.identityId, m]));
    if (profile) map.set(profile.identityId, profile);
    return map;
  }, [chat.members, profile]);
  const mentionable: Mentionable[] = chat.members.map((m) => ({ id: m.identityId, name: m.name, color: m.color, avatar: m.avatar }));

  useEffect(() => {
    composer.current?.focus();
    setEditing(null);
  }, [chat.id]);

  const submit = async (text: string) => {
    const replying = replyTo;
    setReplyTo(null);
    const prepared = await outgoing.take();
    // Only a link to a GIF or a video: send the file itself, so it plays
    // in the chat, instead of the link. If it can't be fetched, the link goes.
    const media = prepared.length === 0 ? mediaLink(text) : null;
    if (media) {
      outgoing.setPreparing(true);
      const file = await downloadLinkFile(media).catch(() => null);
      outgoing.setPreparing(false);
      if (file) {
        send.mutate({ body: "", options: { replyTo: replying?.id ?? null, mentions: [], files: [file] } });
        return;
      }
    }
    send.mutate(
      { body: text, options: { replyTo: replying?.id ?? null, mentions: mentionsIn(text, people), files: prepared } },
      {
        onSuccess: (m) =>
          void addLinkPreview(m, (file) => send.mutate({ body: "", options: { replyTo: null, mentions: [], files: [file] } })),
      },
    );
  };

  // A GIF goes as a file, fetched through your mailbox server first.
  const sendGif = async (g: GifInfo) => {
    const file = await gifFile(g);
    const replying = replyTo;
    setReplyTo(null);
    send.mutate({ body: "", options: { replyTo: replying?.id ?? null, mentions: [], files: [file] } });
  };

  const editLast = () => {
    const last = [...(messages.data ?? [])].reverse().find((m) => m.mine && !m.id.startsWith("local-") && m.body);
    if (last) setEditing(last.id);
  };

  const actions = usePeopleActions();
  // The other person in a direct chat.
  const other = chat.kind === "direct" ? chat.members[0] : undefined;
  const communities = useCommunities((s) => s.communities);
  const pin = usePinMessage(chat.id);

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

  // Where unread messages started when the chat opened: a "New messages"
  // divider sits there until you leave the chat. Messages that arrive while
  // the window is in the background start one too.
  const [unreadAfter, setUnreadAfter] = useState<number | null>(chat.unread > 0 ? chat.readUpTo : null);
  useEffect(() => {
    setUnreadAfter(chat.unread > 0 ? chat.readUpTo : null);
  }, [chat.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (chat.unread > 0 && unreadAfter === null && !document.hasFocus()) setUnreadAfter(chat.readUpTo);
  }, [chat.unread]); // eslint-disable-line react-hooks/exhaustive-deps

  // Scrolling, search and Jump to latest: the same as in a community channel.
  const loadOlder = useLoadOlder(chat.id);
  const list = messages.data;
  const { scroller, content, onScroll, jump, newBelow, readingBack, toLatest, searching, setSearching } = useChatScroll({
    id: chat.id,
    list,
    hasOlder: () => hasOlder(chat.id),
    loadOlder,
    composer,
  });

  // "Waiting for … to come online" only once a message has waited a while:
  // every message waits a moment while it's delivered, and a notice that
  // flashes on each send says something's wrong when nothing is.
  const waitingSince = Math.min(Infinity, ...(messages.data ?? []).filter((m) => m.mine && m.status === "waiting").map((m) => m.sentAt));
  const waiting = useWaitedPast(waitingSince, WAITING_NOTICE_AFTER_MS);
  // How messages reach them: a connection that's open says Direct or
  // Through a relay; with none open, your newest message waiting on their
  // mailbox (Sent) says your devices can't connect right now.
  const newestMine = (messages.data ?? []).reduce<Message | null>((a, m) => (m.mine && (!a || m.sentAt > a.sentAt) ? m : a), null);
  // A new connection starts through a relay and usually goes direct within
  // seconds: until then it says it's still connecting, not "Through a relay".
  const route: MessageRoute | null = path
    ? path.direct
      ? "direct"
      : path.settling
        ? "connecting"
        : "relay"
    : newestMine?.status === "stored"
      ? "mailbox"
      : null;

  return (
    <Pane main glow={group ? undefined : chat.members[0]?.color} className="relative min-w-0 flex-1">
      <DropOverlay shown={outgoing.dragging && !chat.left} to={name} note="Up to 10 files, 100 MB each, end-to-end encrypted." />
      <ForwardDialog message={forwarding} onClose={() => setForwarding(null)} />
      <MessageInfoDialog message={infoFor} chat={chat} people={people} onClose={() => setInfoFor(null)} />
      <PaneHeader>
        <BackToChats />
        {chat.kind === "direct" && chat.members[0] ? (
          <ProfileOpener identity={chat.members[0].identityId} label={name} className="flex-none">
            <ChatAvatar chat={chat} size="sm" />
          </ProfileOpener>
        ) : (
          <ChatAvatar chat={chat} size="sm" />
        )}
        {/* With little room, how it's encrypted is the lock alone, so your friend's status still reads. */}
        <div className="@container min-w-0 flex-1">
          <h2 className="truncate font-medium">{name}</h2>
          <p className="flex min-w-0 items-center gap-1 overflow-hidden text-[11.5px] whitespace-nowrap text-faint">
            {!group && chat.members[0] && (
              <>
                {chat.members[0].blocked ? (
                  <span>Blocked</span>
                ) : chat.members[0].friend ? (
                  <PresenceLabel presence={chat.members[0].presence} status={chat.members[0].status} game={chat.members[0].game} className="max-w-[260px] min-w-8 truncate" />
                ) : (
                  <span>Not your friend yet</span>
                )}
                {!narrow && <span aria-hidden>·</span>}
              </>
            )}
            {narrow ? (
              group && <span className="truncate">{chat.members.length + 1} people</span>
            ) : (
              <>
                <Lock className="size-3 shrink-0" />
                <span className="truncate @max-[330px]:sr-only">{chat.ready ? "End-to-end encrypted" : "Setting up encryption"}</span>
                {group && (
                  <span className="shrink-0">
                    <span aria-hidden className="@max-[330px]:hidden">
                      ·{" "}
                    </span>
                    {chat.members.length + 1} people
                  </span>
                )}
              </>
            )}
            <AnimatePresence mode="wait" initial={false}>
              {route && !narrow && (
                <motion.span key={route} {...fade} className="flex shrink-0 items-center gap-1 @max-[200px]:hidden">
                  <span aria-hidden>·</span>
                  <span
                    data-tooltip={routeText(route, path, group, name)}
                    data-tooltip-side="bottom"
                    className={cn(route === "direct" && "text-success", route === "mailbox" && "text-warning")}
                  >
                    {route === "connecting" ? <Shimmer>{ROUTE_LABEL[route]}</Shimmer> : ROUTE_LABEL[route]}
                  </span>
                </motion.span>
              )}
            </AnimatePresence>
            {/* Messages waiting to be delivered: said here, next to how they
                travel, rather than under the message box. */}
            <AnimatePresence initial={false}>
              {(waiting || !chat.ready) && (
                <motion.span key="waiting" {...fade} className="flex min-w-0 items-center gap-1">
                  <span aria-hidden>·</span>
                  <span
                    className="truncate text-warning"
                    data-tooltip={
                      !chat.ready
                        ? group
                          ? "Messages send as soon as someone in the group is online."
                          : `Messages send as soon as ${name}'s device is online.`
                        : "Your messages are on their way and arrive when they're online."
                    }
                    data-tooltip-side="bottom"
                  >
                    {group ? "Waiting for the others" : `Waiting for ${name}`}
                  </span>
                </motion.span>
              )}
            </AnimatePresence>
          </p>
        </div>
        {group && <JoinCall chat={chat} people />}
        <Button
          variant="ghost"
          size="bar"
          aria-label="Voice call"
          data-tooltip={inCall ? "You're already in a call" : group ? (chat.groupCall ? "A call is going. Join it." : "Call everyone") : "Voice call"}
          data-tooltip-side="bottom"
          disabled={!canCall || inCall || !!chat.groupCall}
          onClick={() => void startCall(chat.id)}
        >
          <Phone />
        </Button>
        {!group && (
          <Button
            variant="ghost"
            size="bar"
            aria-label="Video call"
            data-tooltip={!CAN_DO_VIDEO ? "Video calls need a newer system" : inCall ? "You're already in a call" : "Video call"}
            data-tooltip-side="bottom"
            disabled={!CAN_DO_VIDEO || !canCall || inCall}
            onClick={() => void startCall(chat.id, true)}
          >
            <Video />
          </Button>
        )}
        {!narrow && (
          <>
            <Button
              variant="ghost"
              size="bar"
              aria-label="Search messages"
              aria-pressed={searching}
              data-tooltip="Search messages (Ctrl+F)"
              data-tooltip-side="bottom"
              onClick={() => setSearching((s) => !s)}
            >
              <Search />
            </Button>
            <ChatPinsButton chatId={chat.id} />
            <Button
              variant="ghost"
              size="bar"
              aria-label={inspectorOpen ? "Hide details" : "Show details"}
              aria-expanded={inspectorOpen}
              data-tooltip={inspectorOpen ? "Hide details" : "Show details"}
              data-tooltip-side="bottom"
              onClick={toggleInspector}
              className={cn(inspectorOpen && "selected text-volt-text")}
            >
              {inspectorOpen ? <PanelRightClose /> : <PanelRight />}
            </Button>
          </>
        )}
        <Button
          variant="ghost"
          size="bar"
          aria-label="More"
          aria-expanded={chatMenu.expanded}
          data-tooltip="More"
          data-tooltip-side="bottom"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const phoneItems: MenuItem[] = narrow
              ? [
                  { label: "Search messages", icon: <Search />, run: () => setSearching(true) },
                  { label: "Pinned messages", icon: <Pin />, run: showPins },
                  { label: "Details", icon: <PanelRight />, run: toggleInspector },
                ]
              : [];
            chatMenu.open(
              menuAtButton(e, r.right - 192, r.bottom + 4),
              [...phoneItems, ...chatItems(chat, true)],
            );
          }}
        >
          <MoreHorizontal />
        </Button>
        {chatMenu.menu}
      </PaneHeader>
      <AnimatePresence initial={false}>
        {searching && <ChatSearch chat={chat} onClose={() => setSearching(false)} />}
      </AnimatePresence>
      <ChatCall chat={chat} />
      {!group && chat.members[0] && <KeyChangedBar contact={chat.members[0]} />}

      <WallpaperArea place={chat.id}>
      <div ref={scroller} data-chat-scroller onScroll={onScroll} className="relative flex-1 overflow-y-auto pt-3 pb-6">
        <div ref={content}>
        {list && !hasOlder(chat.id) && <ChatStart chat={chat} name={name} />}
        {list && hasOlder(chat.id) && (
          <div className="flex justify-center py-2">
            <Spinner />
          </div>
        )}
        {list && profile && (
          <MessageList
            messages={list}
            unreadAfter={unreadAfter}
            me={profile.identityId}
            people={people}
            editing={editing}
            onEdit={(id, on) => setEditing(on ? id : null)}
            onReply={(m) => {
              setReplyTo(m);
              composer.current?.focus();
            }}
            onForward={setForwarding}
            onInfo={setInfoFor}
            onJump={jump}
            onPin={chat.rights.editGroup ? (id, on) => pin.mutate({ id, on }) : undefined}
            moderator={chat.kind === "group" && !!chat.owner && chat.rights.editGroup}
            canCall={canCall && !inCall}
            quiet={chat.request}
          />
        )}
        </div>
      </div>

      </WallpaperArea>

      <JumpToLatest newBelow={newBelow} readingBack={readingBack} onClick={toLatest} />
      <TypingLine names={typing} />
      {other?.blocked ? (
        <div className="m-4 flex items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-[13px] text-muted">
          <Ban className="size-4 shrink-0" />
          <span className="flex-1">You blocked {other.name}. They can't message you, and you can't message them.</span>
          <Button size="sm" variant="ghost" onClick={() => void actions.unblock(other)}>
            Unblock
          </Button>
        </div>
      ) : chat.left ? (
        <div className="m-4 flex items-center gap-2 rounded-xl border border-line bg-surface px-4 py-3 text-[13px] text-muted">
          <LogOut className="size-4" /> {endedText(chat)} You can still read what was said.
        </div>
      ) : (
        <>
        <AnimatePresence initial={false}>
        {other && !other.friend && (
          <RequestBanner
            key="request"
            name={other.name}
            request={chat.request}
            communities={sharedCommunities(communities, other.identityId)}
            onAdd={() => void (chat.request ? actions.approve(other) : actions.befriend(other))}
            onDecline={() => void actions.decline(other)}
            onBlock={() => void actions.block(other)}
          />
        )}
        </AnimatePresence>
        <Composer
          key={chat.id}
          ref={composer}
          initialText={draft.text}
          onTextChange={(text) => text !== draft.text && updateDraft(chat.id, { text })}
          placeholder={narrow ? "Message" : `Message ${name}`}
          onSend={(t) => void submit(t)}
          canSendEmpty={files.length > 0}
          people={mentionable}
          format={livePieces}
          emoji={composerEmoji}
          onPasteFiles={outgoing.pasted}
          onEditLast={editLast}
          onEscape={() => setReplyTo(null)}
          onTyping={(t) => void api.setTyping(chat.id, t).catch(() => {})}
          tools={(insert) => (
            <ExpressionButtons onEmoji={insert} onGif={sendGif} gifs={gifs.shown && !chat.request ? gifs : undefined} />
          )}
          leading={<AttachButton onPick={() => void outgoing.pick()} />}
          above={<ComposerAbove replyTo={replyTo} people={people} onStopReplying={() => setReplyTo(null)} outgoing={outgoing} />}
          footer={
            outgoing.preparing ? (
              "Preparing files…"
            ) : send.error ? (
              <span className="text-danger">{errorMessage(send.error)}</span>
            ) : undefined
          }
        />
        </>
      )}
    </Pane>
  );
}

/**
 * Where the chat's history starts. The header already says it's end-to-end
 * encrypted, so this only says who it's with, and while encryption is
 * still being set up, when that happens.
 */
function ChatStart({ chat, name }: { chat: ChatSummary; name: string }) {
  return (
    <div className="mx-4 mb-4 flex flex-col items-start gap-2 pt-2">
      <ChatAvatar chat={chat} size="xl" />
      <h3 className="mt-1 font-display text-xl font-semibold tracking-tight">{name}</h3>
      <p className="text-[13px] text-muted">
        {chat.kind === "group" ? (
          <>
            This is the start of <span className="font-medium text-fg">{name}</span>.
          </>
        ) : (
          <>
            This is the start of your chat with <span className="font-medium text-fg">{name}</span>.
          </>
        )}
        {!chat.ready && " Encryption is set up the first time their device is online."}
      </p>
    </div>
  );
}

/** Closes the details sidebar from its top right corner. */
function CloseDetails() {
  const toggleInspector = useUi((s) => s.toggleInspector);
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="Close details"
      data-tooltip="Close details"
      data-tooltip-side="left"
      onClick={toggleInspector}
      className="absolute top-3 right-3 z-10"
    >
      <X />
    </Button>
  );
}

function PersonInspector({ contact }: { contact: Contact }) {
  return (
    <Pane className="relative w-[300px] shrink-0">
      <CloseDetails />
      <div className="flex flex-col items-center border-b border-line px-5 pt-8 pb-6 text-center">
        <Avatar
          name={contact.name}
          color={contact.color}
          src={contact.avatar}
          size="xl"
          status={contact.friend && !contact.blocked ? contact.presence : undefined}
        />
        <h3 className="mt-3 font-display text-lg font-semibold tracking-tight">{contact.name}</h3>
        {statusText(contact.status) && <p className="mt-1 text-[13px] text-muted">{statusText(contact.status)}</p>}
        <p className="mt-0.5 text-[12.5px] text-faint">
          {contact.blocked ? "Blocked" : contact.friend ? `Friends since ${longDate(contact.addedAt)}` : "Not your friend yet"}
        </p>
        <div className="w-full text-left empty:hidden">
          <DoingPanel identity={contact.identityId} />
        </div>
      </div>
      {contact.about && (
        <section className="border-b border-line px-5 py-4">
          <h4 className="text-[13px] font-medium">About me</h4>
          <p data-selectable className="mt-1.5 text-[13px] leading-relaxed whitespace-pre-line text-muted">
            {contact.about}
          </p>
        </section>
      )}
      <div className="flex-1 overflow-y-auto">
        <SafetyCode contact={contact} />
        <FriendHoldsMine contact={contact} />
        <PinnedSection chatId={useInspectedChat(contact)} />
        <FilesSection chatId={useInspectedChat(contact)} />
      </div>
    </Pane>
  );
}

/** How long a friend's new key is pointed out in your chat with them. */
const KEY_CHANGE_NOTICE_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * "Bob replaced their recovery words": until you dismiss it, for two weeks.
 * A second, different change for the same old words (someone else has
 * them) shows a stronger warning, until you dismiss that.
 */
function KeyChangedBar({ contact }: { contact: Contact }) {
  const other = contact.otherKeyChangeAt;
  const at = other ?? contact.keyChangedAt;
  const key = other ? `key-change-other-seen:${contact.identityId}:${other}` : `key-change-seen:${contact.identityId}:${at}`;
  const [seen, setSeen] = useState(() => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  const show = !!at && !seen && (!!other || Date.now() - at < KEY_CHANGE_NOTICE_MS);
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.div key="key-changed" {...collapse} className="overflow-hidden">
          <div className="mx-3 mt-2 flex items-center gap-3 rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-[13px]">
            <ShieldCheck className="size-4 shrink-0 text-warning" />
            <p className="min-w-0 flex-1 text-fg">
              {other
                ? `Someone else also tried to replace ${contact.name}'s recovery words, so another person may have their old words. The first change was kept. Ask ${contact.name} in person or on a call, and compare your safety code.`
                : `${contact.name} replaced their recovery words, so your safety code with them changed. Compare it again in person or on a call.`}
            </p>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                try {
                  localStorage.setItem(key, "1");
                } catch {
                  // Shows again next time; nothing else depends on it.
                }
                setSeen(true);
              }}
            >
              Got it
            </Button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function SafetyCode({ contact }: { contact: Contact }) {
  return (
    <section className="border-b border-line px-5 py-4">
      <h4 className="flex items-center gap-1.5 text-[13px] font-medium">
        <ShieldCheck className="size-4 text-volt-text" /> Safety code
      </h4>
      {contact.keyChangedAt && (
        <p className="mt-2 rounded-lg bg-warning/10 px-2.5 py-1.5 text-[12.5px] leading-relaxed text-fg">
          {contact.name} replaced their recovery words on {longDate(contact.keyChangedAt)}, so this code changed. Compare it again.
        </p>
      )}
      {contact.otherKeyChangeAt && (
        <p className="mt-2 rounded-lg bg-warning/10 px-2.5 py-1.5 text-[12.5px] leading-relaxed text-fg">
          On {longDate(contact.otherKeyChangeAt)} someone else also tried to replace {contact.name}'s recovery words. Check with{" "}
          {contact.name} that this code is theirs.
        </p>
      )}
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
  const can = chat.rights;
  const live = !chat.left;
  const people = usePeopleActions();
  const menu = useContextMenu();
  const ownerName =
    chat.owner === profile?.identityId ? "you" : (chat.members.find((m) => m.identityId === chat.owner)?.name ?? "the owner");
  // Who the owner is about to hand the group to, while they confirm.
  const [handTo, setHandTo] = useState<Contact | null>(null);
  const memberItems = (m: Contact) => {
    const items = personItems(m, people);
    if (live && can.manage && m.identityId !== chat.owner) {
      items.push({ label: "Transfer ownership…", icon: <Crown />, run: () => setHandTo(m) });
    }
    return items;
  };

  return (
    <Pane className="relative w-[300px] shrink-0">
      {menu.menu}
      <TransferDialog chat={chat} to={handTo} onClose={() => setHandTo(null)} />
      <CloseDetails />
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
            {live && can.editGroup && (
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
            {live && can.addPeople && (
              <Button size="sm" variant="ghost" onClick={() => open("addPeople", chat.id)}>
                <UserPlus /> Add
              </Button>
            )}
          </div>
          {profile && (
            <div className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-hover">
              <ProfileOpener identity={profile.identityId} label={profile.name}>
                <Avatar name={profile.name} color={profile.color} src={profile.avatar} size="sm" />
                <span className="flex-1 truncate text-[13.5px]">{profile.name} (you)</span>
              </ProfileOpener>
              <RoleBadge chat={chat} identity={profile.identityId} />
            </div>
          )}
          {chat.members.map((m) => {
            const isOwner = m.identityId === chat.owner;
            return (
              <div
                key={m.identityId}
                onContextMenu={(e) => menu.open(e, memberItems(m))}
                className="group relative flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-hover"
              >
                <ProfileOpener identity={m.identityId} label={m.name}>
                  <Avatar name={m.name} color={m.color} src={m.avatar} size="sm" status={m.friend && !m.blocked ? m.presence : undefined} />
                  <span className="min-w-0 flex-1 text-[13.5px]">
                    <span className="block truncate">
                      {m.name}
                      {m.blocked && <span className="ml-1.5 text-[11.5px] text-faint">Blocked</span>}
                    </span>
                    {m.friend && !m.blocked && m.game && <PlayingLine game={m.game} className="text-[12px] text-muted" />}
                  </span>
                </ProfileOpener>
                {live && can.manage && !isOwner && (
                  <PermissionsButton chat={chat} identity={m.identityId} name={m.name} onTransfer={() => setHandTo(m)} />
                )}
                {live && can.removePeople && !isOwner && (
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
                {!m.friend && !m.blocked && (
                  <button
                    type="button"
                    aria-label={`Add ${m.name} as a friend`}
                    data-tooltip="Add friend"
                    data-tooltip-side="left"
                    onClick={() => void people.befriend(m)}
                    className="rounded-md p-1 text-faint hover:bg-hover hover:text-volt-text"
                  >
                    <UserPlus className="size-4" />
                  </button>
                )}
                <RoleBadge chat={chat} identity={m.identityId} />
              </div>
            );
          })}
          {chat.owner && !can.manage && (
            <p className="px-2 pt-2 text-[12px] text-faint">
              {can.addPeople || can.removePeople || can.editGroup || can.deleteGroup
                ? `${ownerName === "the owner" ? "The owner" : ownerName[0]!.toUpperCase() + ownerName.slice(1)} lets you ${describe(can)}.`
                : `Only ${ownerName} and people they allow can add or remove people, rename the group, pin messages and delete it.`}
            </p>
          )}
        </section>
        <PinnedSection chatId={chat.id} />
        <FilesSection chatId={chat.id} />
        <GroupEndSection chat={chat} />
      </div>
    </Pane>
  );
}

/** Leave the group, delete it for everyone, or remove it once you're out. */
function GroupEndSection({ chat }: { chat: ChatSummary }) {
  const open = useUi((s) => s.open);
  const end = groupEnd(chat);
  if (!end) return null;
  const Icon = end.label === "Leave group" ? LogOut : Trash2;
  return (
    <section className="px-3 py-3">
      <button
        type="button"
        onClick={() => open("endGroup", chat.id)}
        className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-[13.5px] text-danger hover:bg-danger/10"
      >
        <Icon className="size-4" />
        {end.label}
      </button>
    </section>
  );
}

function describe(r: { addPeople: boolean; removePeople: boolean; editGroup: boolean; deleteGroup?: boolean }) {
  const parts = [
    r.addPeople && "add people",
    r.removePeople && "remove people",
    r.editGroup && "rename the group and pin messages",
    r.deleteGroup && "delete the group",
  ].filter(Boolean) as string[];
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "");
}

/** Owner, or what a member may do, as small badges. */
function RoleBadge({ chat, identity }: { chat: ChatSummary; identity: string }) {
  if (chat.kind !== "group") return null;
  if (identity === chat.owner) {
    return (
      <span className="flex items-center gap-1 rounded-md bg-volt-soft px-1.5 py-0.5 text-[11px] font-medium text-volt-text" data-tooltip="Owns the group, and can do everything">
        <Crown className="size-3" /> Owner
      </span>
    );
  }
  const g = chat.grants.find((x) => x.identity === identity);
  if (!g) return null;
  return (
    <span className="flex items-center gap-1 rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] text-muted" data-tooltip={`Can ${describe(g)}`}>
      <ShieldCheck className="size-3" /> Admin
    </span>
  );
}

/** Asks before handing the group to another member. */
function TransferDialog({ chat, to, onClose }: { chat: ChatSummary; to: Contact | null; onClose: () => void }) {
  const transfer = useTransferGroup();
  // Keep the name while the dialog closes.
  const [shown, setShown] = useState<Contact | null>(null);
  if (to && to !== shown) setShown(to);
  const name = (to ?? shown)?.name ?? "";
  const close = () => {
    transfer.reset();
    onClose();
  };
  return (
    <Dialog
      open={!!to}
      onClose={close}
      title={`Make ${name} the owner?`}
      description={`${name} gets every right you have in ${chat.title}. You become a member, and can then leave.`}
      className="max-w-md"
    >
      {transfer.error && <p className="text-[12.5px] text-danger">{errorMessage(transfer.error)}</p>}
      <div className="mt-2 flex justify-end gap-2">
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={transfer.isPending || !to}
          onClick={() => to && transfer.mutate({ chatId: chat.id, identity: to.identityId }, { onSuccess: close })}
        >
          Transfer ownership
        </Button>
      </div>
    </Dialog>
  );
}

/** The owner's menu for what one member may do. */
function PermissionsButton({ chat, identity, name, onTransfer }: { chat: ChatSummary; identity: string; name: string; onTransfer: () => void }) {
  const placeMenu = useMenuPosition();
  const [open, setOpen] = useState(false);
  const set = useSetGroupGrant();
  const box = useRef<HTMLDivElement>(null);
  const g = chat.grants.find((x) => x.identity === identity) ?? { identity, addPeople: false, removePeople: false, editGroup: false, deleteGroup: false };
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
  const toggle = (k: "addPeople" | "removePeople" | "editGroup" | "deleteGroup", v: boolean) =>
    set.mutate({ chatId: chat.id, grant: { ...g, [k]: v } });
  return (
    <div ref={box} className={cn(!open && "opacity-0 group-hover:opacity-100")}>
      <button
        type="button"
        aria-label={`What ${name} may do`}
        aria-expanded={open}
        data-tooltip="Permissions"
        data-tooltip-side="left"
        onClick={() => setOpen((o) => !o)}
        className="rounded-md p-1 text-faint hover:bg-hover hover:text-fg"
      >
        <SlidersHorizontal className="size-4" />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            {...popDown}
            style={{ transformOrigin: "top right" }}
            ref={placeMenu}
            role="dialog"
            aria-label={`What ${name} may do`}
            className="absolute top-full right-2 z-30 mt-1 w-64 rounded-xl border border-line bg-surface p-3 shadow-pane"
          >
            <p className="text-[13px] font-medium">{name} may</p>
            <p className="mb-2 text-[12px] text-faint">Everyone can send messages. As the owner, you can always do everything.</p>
            {(
              [
                ["addPeople", "Add people", UserPlus],
                ["removePeople", "Remove people", UserMinus],
                ["editGroup", "Rename the group and pin messages", Pencil],
                ["deleteGroup", "Delete the group for everyone", Trash2],
              ] as const
            ).map(([k, label, Icon]) => (
              <label key={k} className="flex items-center gap-2.5 rounded-lg px-1 py-1.5">
                <Icon className="size-4 text-faint" />
                <span className="flex-1 text-[13.5px]">{label}</span>
                <Switch label={label} checked={!!g[k]} onCheckedChange={(v) => toggle(k, v)} />
              </label>
            ))}
            {set.error && <p className="mt-1 text-[12px] text-danger">{errorMessage(set.error)}</p>}
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onTransfer();
              }}
              className="mt-2 flex w-full items-center gap-2.5 rounded-lg border-t border-line px-1 pt-2.5 pb-1 text-left text-[13.5px] hover:text-volt-text"
            >
              <Crown className="size-4 text-faint" /> Transfer ownership…
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** The chat a friend's details panel belongs to. */
function useInspectedChat(contact: Contact) {
  return Route.useParams().chatId ?? contact.identityId;
}

/** Recent files in the chat; click one to see the message it came in. */
/**
 * Files in this chat, newest or biggest first. Files others sent can be
 * deleted from this device, one at a time or several at once.
 */
function FilesSection({ chatId }: { chatId: string }) {
  const messages = useMessages(chatId).data ?? [];
  const qc = useQueryClient();
  const [order, setOrder] = useState<"newest" | "biggest">("newest");
  const [all, setAll] = useState(false);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [freed, setFreed] = useState<number | null>(null);
  const files = messages.flatMap((m) => m.attachments.filter((a) => !a.id.startsWith("local-")).map((a) => ({ m, a }))).reverse();
  if (order === "biggest") files.sort((x, y) => y.a.size - x.a.size);
  const shown = all ? files : files.slice(0, 8);
  // Only files others sent, that are on this device and not pinned.
  const removable = ({ m, a }: (typeof files)[number]) => !m.mine && !m.pinned && a.ready;
  const remove = async (ids: string[]) => {
    const n = ids.length;
    const ask =
      n === 1
        ? "Delete this file from this device? You can download it again while someone still has it."
        : `Delete ${n} files from this device? You can download them again while someone still has them.`;
    if (!confirm(ask)) return;
    setFreed(await api.removeFiles(ids));
    setPicked(new Set());
    setPicking(false);
    void qc.invalidateQueries({ queryKey: ["messages"] });
    void qc.invalidateQueries({ queryKey: ["storage"] });
  };
  return (
    <section className="border-b border-line px-5 py-4">
      <h4 className="flex items-center gap-1.5 text-[13px] font-medium [&_svg]:size-4 [&_svg]:text-faint">
        <File /> Files
        {files.length > 0 && <span className="text-[12px] font-normal text-faint">{files.length}</span>}
        {files.some(removable) && (
          <button
            type="button"
            onClick={() => {
              setPicking((p) => !p);
              setPicked(new Set());
            }}
            className="ml-auto rounded-md px-1.5 py-0.5 text-[12px] font-normal text-muted hover:bg-hover hover:text-fg"
          >
            {picking ? "Cancel" : "Select"}
          </button>
        )}
      </h4>
      {files.length === 0 ? (
        <p className="mt-1.5 text-[12.5px] text-faint">Pictures, videos and files in this chat show up here.</p>
      ) : (
        <>
          {files.length > 1 && (
            <div role="tablist" aria-label="Order" className="mt-2 flex gap-1 text-[12px]">
              {(["newest", "biggest"] as const).map((o) => (
                <button
                  key={o}
                  type="button"
                  role="tab"
                  aria-selected={order === o}
                  onClick={() => setOrder(o)}
                  className={cn("rounded-md px-2 py-0.5", order === o ? "bg-surface-2 text-fg" : "text-muted hover:bg-hover hover:text-fg")}
                >
                  {o === "newest" ? "Newest" : "Biggest"}
                </button>
              ))}
            </div>
          )}
          <ul className="mt-1.5 flex flex-col gap-0.5">
            {shown.map((f) => {
              const { m, a } = f;
              const can = removable(f);
              return (
                <li key={`${m.id}${a.id}`} className="group/file flex items-center gap-1">
                  {picking && (
                    <Checkbox
                      aria-label={`Select ${a.name}`}
                      disabled={!can}
                      checked={picked.has(a.id)}
                      onCheckedChange={(on) =>
                        setPicked((p) => {
                          const n = new Set(p);
                          if (on) n.add(a.id);
                          else n.delete(a.id);
                          return n;
                        })
                      }
                      className="mr-1"
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => document.getElementById(`msg-${m.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" })}
                    className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1.5 py-1 text-left hover:bg-hover"
                  >
                    {a.ready && a.mime.startsWith("image/") ? (
                      <img src={api.attachmentUrl(m.id, a.id)} alt="" className="size-8 shrink-0 rounded-md object-cover" />
                    ) : (
                      <FileText className="size-8 shrink-0 p-1 text-faint" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] text-fg">{a.name}</span>
                      <span className="block text-[11.5px] text-faint">
                        {formatSize(a.size)}
                        {!a.ready ? " · Not on this device" : m.mine ? " · Sent by you" : m.pinned ? " · Pinned" : ""}
                      </span>
                    </span>
                  </button>
                  {can && !picking && (
                    <button
                      type="button"
                      aria-label={`Delete ${a.name} from this device`}
                      data-tooltip="Delete from this device"
                      onClick={() => void remove([a.id])}
                      className="flex size-7 shrink-0 items-center justify-center rounded-lg text-faint opacity-0 group-hover/file:opacity-100 hover:bg-hover hover:text-danger focus-visible:opacity-100"
                    >
                      <X className="size-4" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {files.length > 8 && (
            <button type="button" onClick={() => setAll((a) => !a)} className="mt-1 px-1.5 text-[12.5px] text-muted hover:text-fg">
              {all ? "Show fewer" : `Show all ${files.length}`}
            </button>
          )}
          <AnimatePresence>
            {picking && (
              <motion.div key="bar" {...collapse} className="overflow-hidden">
                <div className="mt-2 flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={picked.size === 0}
                    onClick={() => void remove([...picked])}
                  >
                    <Trash2 /> Delete selected{picked.size > 0 && ` (${picked.size})`}
                  </Button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
          {freed !== null && <p className="mt-1.5 text-[12px] text-faint">Freed {formatSize(freed)}.</p>}
        </>
      )}
    </section>
  );
}

/** A direct chat with someone who isn't your friend: theirs is a request. */
function RequestBanner({
  name,
  request,
  communities,
  onAdd,
  onDecline,
  onBlock,
}: {
  name: string;
  request: boolean;
  /** The communities you share, by name. */
  communities: string[];
  onAdd: () => void;
  onDecline: () => void;
  onBlock: () => void;
}) {
  return (
    <motion.div {...collapse} className="mx-4 mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line bg-surface px-4 py-2.5 text-[13px]">
      <UserPlus className="size-4 shrink-0 text-faint" />
      <span className="min-w-0 flex-1 basis-60 text-muted">
        {request ? (
          <>
            <span className="font-medium text-fg">{name}</span> wants to be friends. They won't see your status or that you've read this until you approve.
          </>
        ) : (
          <>
            <span className="font-medium text-fg">{name}</span> isn't in your friends. Add them to see their status and let them see yours.
          </>
        )}
        {communities.length > 0 && (
          <>
            {" "}
            You're both in <span className="font-medium text-fg">{communities[0]}</span>
            {communities.length === 2 && <> and <span className="font-medium text-fg">{communities[1]}</span></>}
            {communities.length > 2 && ` and ${communities.length - 1} other communities`}.
          </>
        )}
      </span>
      <div className="ml-auto flex items-center gap-3">
        <Button size="sm" variant="primary" onClick={onAdd}>
          {request ? "Approve" : "Add friend"}
        </Button>
        {request && (
          <Button size="sm" variant="ghost" onClick={onDecline}>
            Decline
          </Button>
        )}
        <Button size="sm" variant="ghost" className="text-danger" onClick={onBlock}>
          Block
        </Button>
      </div>
    </motion.div>
  );
}

/** The pin in the chat's header: opens the details at Pinned, with the count. */
function ChatPinsButton({ chatId }: { chatId: string }) {
  const count = usePinned(chatId).data?.length ?? 0;
  const showPins = useUi((s) => s.showPins);
  return <PinsButton count={count} onClick={showPins} />;
}

/** Pinned messages, searchable; click one to see it in the chat. */
function PinnedSection({ chatId }: { chatId: string }) {
  const all = usePinned(chatId).data ?? [];
  const focus = useUi((s) => s.inspectorFocus);
  const clearFocus = useUi((s) => s.clearInspectorFocus);
  const section = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  // Opened from the pin in the header: bring Pinned into view.
  useEffect(() => {
    if (focus !== "pins") return;
    clearFocus();
    requestAnimationFrame(() => {
      section.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      search.current?.focus();
    });
  }, [focus, clearFocus]);
  const chat = useChats().data?.find((c) => c.id === chatId);
  const profile = useProfile();
  const pin = usePinMessage(chatId);
  const person = (id: string): Person =>
    id === profile?.identityId ? profile : (chat?.members.find((m) => m.identityId === id) ?? { name: "Someone", color: "#8a8f98", avatar: null });
  return (
    <section ref={section} className="scroll-mt-2 border-b border-line px-5 py-4">
      <h4 className="flex items-center gap-1.5 text-[13px] font-medium [&_svg]:size-4 [&_svg]:text-faint">
        <Pin /> Pinned
        {all.length > 0 && <span className="text-[12px] font-normal text-faint">{all.length}</span>}
      </h4>
      <PinnedList
        pins={all}
        person={person}
        me={profile?.identityId}
        canPin={chat?.rights.editGroup ?? false}
        onUnpin={(id) => pin.mutate({ id, on: false })}
        searchRef={search}
      />
    </section>
  );
}

/** A group invite from someone who isn't your friend, before you answer it. */
function InvitePane({ chat }: { chat: ChatSummary }) {
  const actions = usePeopleActions();
  const inviter = chat.members.find((m) => m.identityId === chat.invitedBy);
  const others = chat.members.filter((m) => m.identityId !== chat.invitedBy);
  return (
    <Pane main className="min-w-0 flex-1 items-center justify-center p-6">
      <div className="flex max-w-sm flex-col items-center text-center">
        <ChatAvatar chat={chat} size="xl" />
        <h2 className="mt-4 font-display text-xl font-semibold tracking-tight">{chat.title}</h2>
        <p className="mt-2 text-muted">
          <span className="font-medium text-fg">{inviter?.name ?? "Someone"}</span> added you to this group, and isn't your friend.
          {others.length > 0 && <> Also in it: {others.map((m) => m.name).join(", ")}.</>}
        </p>
        <p className="mt-2 text-[13px] text-faint">Nothing from the group shows, and nobody there hears from you, until you join.</p>
        <div className="mt-5 flex gap-2">
          <Button variant="primary" onClick={() => void actions.acceptInvite(chat.id)}>
            Join
          </Button>
          <Button variant="ghost" onClick={() => void actions.declineInvite(chat.id)}>
            Decline
          </Button>
          {inviter && (
            <Button variant="ghost" className="text-danger" onClick={() => void actions.blockInviter(chat.id, inviter)}>
              Block {inviter.name}
            </Button>
          )}
        </div>
      </div>
    </Pane>
  );
}

/** Opens someone's profile card when you click their picture or name. */
function ProfileOpener({ identity, label, className, children }: { identity: string; label: string; className?: string; children: React.ReactNode }) {
  const trigger = useProfileTrigger(identity);
  return (
    <span {...trigger} aria-label={`${label}'s profile`} className={cn("flex min-w-0 flex-1 items-center gap-2.5 cursor-pointer", className)}>
      {children}
    </span>
  );
}
