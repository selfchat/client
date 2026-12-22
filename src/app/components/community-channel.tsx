/**
 * A channel in a community: a header with its name and topic, search and
 * buttons for pinned messages and the members; then messages and the
 * composer (the same ones direct chats use, with files, pictures and GIFs),
 * or, in a voice channel, a tile for each person in it. The members or
 * pinned panel sits beside it, or slides over it in a narrow window.
 */
import { VoiceStage } from "./call-stage";
import { useNarrow } from "../lib/narrow";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { BellOff, CheckCheck, ChevronLeft, Hash, LogIn, MoreHorizontal, Pin, Search, Settings, ShieldCheck, UserPlus, Users, Volume2 } from "@selfchat/ui/icons";
import { Button, Composer, IconTile, Pane, PaneHeader, Spinner, TypingLine, cn, collapse, drawer, fade, sidePanel, type Mentionable } from "@selfchat/ui";
import { api, type ChatSummary, type EmbedInfo, type GifInfo, type Message, type PinnedMessage } from "../core/api";
import { hasOlder, useCall, useContactPictures, useLoadOlder, useMessages, usePinMessage, usePinned, useProfile, useSendMessage } from "../core/queries";
import {
  communityHasOlder,
  forgetCommunityHistory,
  useCommunityMessages,
  useCommunityPins,
  useLoadOlderCommunity,
  usePinCommunityMessage,
  useSendCommunityMessage,
} from "../core/community-queries";
import { useDraft, useDrafts } from "../core/drafts";
import { LIVE, ME, canManageChannels, may, memberContact, useCommunities, type Community, type Channel } from "../core/communities";
import { useUi } from "../core/ui-store";
import { WIDE_FOR_MEMBERS, useMediaQuery } from "../lib/media-query";
import { stepBack } from "../lib/back-button";
import { ForwardDialog } from "./forward-dialog";
import { MessageList } from "./message-list";
import { JumpToLatest, useChatScroll } from "./chat-scroll";
import { AttachButton, ComposerAbove, DropOverlay, gifFile, useOutgoingFiles } from "./outgoing-files";
import { useGifsAvailable } from "./gif-button";
import { ExpressionButtons } from "./expression-buttons";
import { livePieces } from "../lib/live-format";
import { composerEmoji } from "../lib/emoji";
import { CommunityEmojiProvider, useCommunityEmoji, withCustomEmoji } from "./community-emoji-context";
import { PinnedList, PinsButton } from "./pinned";
import { useChannelNotifications } from "./channel-notifications";
import { CommunityOfflineBar } from "./community-offline";
import { useCommunityAction } from "./community-dialogs";
import { useContextMenu, type MenuItem } from "./menu";
import { mentionsIn, type Person } from "./message";
import { ChatSearch } from "./search";
import { MembersPane } from "./community-members";
import { joinVoiceChannel, useInChannel, useVoiceChannel, useVoicePersonMenu } from "./community-voice";
import { menuAtButton } from "../lib/menu-point";
import { addLinkPreview, sendWithLinks, type LinkPlace, type Written } from "../lib/link-preview";

const members = sidePanel(240);

/** A channel's messages and how to send one, wherever the channel lives. */
interface ChannelMessages {
  list: Message[] | undefined;
  /** Couldn't be read: its server didn't answer. */
  failed: boolean;
  /** Rejects when it couldn't be sent, which is shown already. */
  send: (m: Written) => Promise<Message>;
  setPreview: (m: Message, embed: EmbedInfo) => Promise<void>;
  hasOlder: () => boolean;
  loadOlder: (since?: number) => Promise<void>;
}

/** On a community server. */
function useServerChannel(community: Community, channel: Channel): ChannelMessages {
  const qc = useQueryClient();
  const messages = useCommunityMessages(community.id, channel.id);
  const send = useSendCommunityMessage(community.id, channel.id);
  const loadOlder = useLoadOlderCommunity(community.id, channel.id);
  const reload = useCommunities((s) => s.reload);
  // Leaving a channel lets go of the older messages scrolled back to.
  useEffect(() => () => forgetCommunityHistory(qc, channel.id), [qc, channel.id]);
  // Messages that can't be read: ask whether the server is there at all, so
  // the community shows as not responding instead of loading for ever.
  const failed = messages.isError;
  useEffect(() => {
    if (failed && !community.offline) void reload(community.id);
  }, [failed]); // eslint-disable-line react-hooks/exhaustive-deps
  // Back online: read the channel again.
  useEffect(() => {
    if (!community.offline && failed) void messages.refetch();
  }, [community.offline]); // eslint-disable-line react-hooks/exhaustive-deps
  return {
    list: messages.data,
    failed,
    send: (m) => send.mutateAsync({ ...m, nonce: crypto.randomUUID() }),
    setPreview: (m, embed) => api.setCommunityEmbed(community.id, m.id, embed),
    hasOlder: () => communityHasOlder(channel.id),
    loadOlder,
  };
}

/** The browser preview's sample channels, kept like chats. */
function useSampleChannel(_community: Community, channel: Channel): ChannelMessages {
  const messages = useMessages(channel.id);
  const send = useSendMessage(channel.id);
  const loadOlder = useLoadOlder(channel.id);
  return {
    list: messages.data,
    failed: messages.isError,
    send: ({ text: body, ...options }) => send.mutateAsync({ body, options }),
    setPreview: (m, embed) => api.setEmbed(m.id, embed),
    hasOlder: () => hasOlder(channel.id),
    loadOlder,
  };
}

/** Messages with a link that wait for their server, until it has them. Lost when selfchat closes. */
const waitingLinks: { channel: string; body: string; at: number }[] = [];

/** Gives messages that waited for their server the previews of their links, once they're there. */
function useWaitingPreviews(channel: string, list: Message[] | undefined, place: LinkPlace) {
  useEffect(() => {
    for (const w of waitingLinks.filter((x) => x.channel === channel)) {
      const sent = list?.findLast((m) => m.mine && !m.id.startsWith("local-") && m.body === w.body && m.sentAt >= w.at);
      if (!sent) continue;
      waitingLinks.splice(waitingLinks.indexOf(w), 1);
      if (!sent.embed) void addLinkPreview(sent, place);
    }
  }, [channel, list]); // eslint-disable-line react-hooks/exhaustive-deps
}

// Chosen once: the app never switches between the two while it runs.
const useChannelMessages = LIVE ? useServerChannel : useSampleChannel;

/** A channel's pinned messages, newest pin first, and how to pin or unpin one. */
interface ChannelPins {
  pins: PinnedMessage[];
  pin: (messageId: string, on: boolean) => void;
}

function useServerPins(community: Community, channel: Channel): ChannelPins {
  const pins = useCommunityPins(community.id, channel.id, channel.kind === "text");
  const pin = usePinCommunityMessage(community.id, channel.id);
  return { pins: pins.data ?? [], pin: (id, on) => pin.mutate({ id, on }) };
}

function useSamplePins(_community: Community, channel: Channel): ChannelPins {
  const pins = usePinned(channel.id);
  const pin = usePinMessage(channel.id);
  return { pins: pins.data ?? [], pin: (id, on) => pin.mutate({ id, on }) };
}

const useChannelPins = LIVE ? useServerPins : useSamplePins;

/** Whether you may pin and delete others' messages in a channel. */
function useCanPin(community: Community, channel: Channel): boolean {
  return may(community, "manageMessages", channel.id);
}

/** Everyone in the community by identity, with you under your own. */
function useCommunityPeople(community: Community): Map<string, Person> {
  const profile = useProfile();
  const pictures = useContactPictures();
  const meIdentity = profile?.identityId;
  return useMemo(() => {
    const map = new Map<string, Person>();
    for (const m of community.members) map.set(m.id === ME ? (meIdentity ?? ME) : m.id, { name: m.name, color: m.color, avatar: pictures.get(m.id) ?? null, nameColor: m.nameColor });
    if (profile) map.set(profile.identityId, profile);
    const owner = community.members.find((m) => m.owner);
    const id = owner?.id === ME ? meIdentity : owner?.id;
    if (id && map.has(id)) map.set(id, { ...map.get(id)!, communityOwner: true });
    return map;
  }, [community.members, profile, meIdentity, pictures]);
}

/** Beside the channel: what's pinned in it. */
function PinnedPane({ community, channel, className }: { community: Community; channel: Channel; className?: string }) {
  const { pins, pin } = useChannelPins(community, channel);
  const people = useCommunityPeople(community);
  const profile = useProfile();
  const canPin = useCanPin(community, channel);
  return (
    <Pane className={cn("w-[240px] shrink-0", className)}>
      <PaneHeader>
        <h2 className="flex-1 font-medium">Pinned</h2>
        {pins.length > 0 && <span className="text-[12.5px] text-faint">{pins.length}</span>}
      </PaneHeader>
      <div className="flex-1 overflow-x-hidden overflow-y-auto px-3 pb-3">
        <PinnedList
          pins={pins}
          person={(id) => people.get(id) ?? { name: "Someone", color: "#8a8f98", avatar: null }}
          me={profile?.identityId}
          canPin={canPin}
          onUnpin={(id) => pin(id, false)}
        />
      </div>
    </Pane>
  );
}

/** The names of people typing in a channel right now, not counting you. */
function useTypingNames(community: Community, channelId: string): string[] {
  const typing = useCommunities((s) => s.typing[channelId]);
  const [now, setNow] = useState(() => Date.now());
  const until = Math.max(0, ...Object.values(typing ?? {}));
  // Look again when the last one should stop showing.
  useEffect(() => {
    if (until <= Date.now()) return;
    const t = setTimeout(() => setNow(Date.now()), until - Date.now() + 50);
    return () => clearTimeout(t);
  }, [until]);
  return Object.entries(typing ?? {})
    .filter(([, end]) => end > now)
    .map(([id]) => community.members.find((m) => m.id === id)?.name ?? "Someone");
}
const sheet = drawer("right");
const TOUCH = typeof window !== "undefined" && matchMedia("(pointer: coarse)").matches;

export function CommunityChannel({ community, channel }: { community: Community; channel: Channel }) {
  const open = useCommunities((s) => s.open);
  const setViewing = useCommunities((s) => s.setViewing);
  useEffect(() => open(community.id, channel.id), [community.id, channel.id, open]);
  // Its new messages aren't unread while you're looking at it.
  useEffect(() => {
    setViewing(channel.id);
    const back = () => open(community.id, channel.id);
    window.addEventListener("focus", back);
    return () => {
      setViewing(null);
      window.removeEventListener("focus", back);
    };
  }, [community.id, channel.id, open, setViewing]);

  const wide = useMediaQuery(WIDE_FOR_MEMBERS);
  const dockedOpen = useUi((s) => s.membersOpen);
  const toggleDocked = useUi((s) => s.toggleMembers);
  const [sheetOpen, setSheetOpen] = useState(false);
  // The members panel hides first in a narrow window; it opens over the channel instead.
  useEffect(() => {
    if (wide) setSheetOpen(false);
  }, [wide]);
  useEffect(() => setSheetOpen(false), [channel.id]);
  useEffect(() => {
    if (!sheetOpen) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && setSheetOpen(false);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [sheetOpen]);
  const panelOpen = wide ? dockedOpen : sheetOpen;
  const toggle = () => (wide ? toggleDocked() : setSheetOpen((s) => !s));
  // The panel shows the members or what's pinned; pinned is only for text channels.
  const [view, setView] = useState<"members" | "pins">("members");
  const showing = channel.kind === "text" ? view : "members";
  const show = (v: "members" | "pins") => {
    if (panelOpen && showing === v) toggle();
    else {
      setView(v);
      if (!panelOpen) toggle();
    }
  };
  const membersShown = panelOpen && showing === "members";
  const pinsShown = panelOpen && showing === "pins";
  const panel = (className?: string) =>
    showing === "pins" ? (
      <PinnedPane community={community} channel={channel} className={className} />
    ) : (
      <MembersPane community={community} className={className} />
    );

  return (
    <CommunityEmojiProvider community={community}>
      {channel.kind === "voice" ? (
        <VoiceChannel community={community} channel={channel} membersShown={membersShown} onToggleMembers={() => show("members")} />
      ) : (
        <TextChannel
          key={channel.id}
          community={community}
          channel={channel}
          membersShown={membersShown}
          onToggleMembers={() => show("members")}
          pinsShown={pinsShown}
          onTogglePins={() => show("pins")}
        />
      )}
      <AnimatePresence initial={false}>
        {wide && dockedOpen && (
          <motion.div key="members" {...members.panel} className="flex shrink-0 overflow-hidden">
            <motion.div {...members.content} className="flex w-[240px] shrink-0">
              {panel()}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {!wide && sheetOpen && (
          <>
            <motion.div key="backdrop" {...fade} className="absolute inset-0 z-30 rounded-[14px] bg-black/45" onClick={() => setSheetOpen(false)} />
            <motion.div
              key="sheet"
              {...sheet}
              data-back-closes
              // Swiped back out to the right, it closes.
              drag={TOUCH ? "x" : false}
              dragDirectionLock
              dragConstraints={{ left: 0, right: 0 }}
              dragElastic={{ left: 0, right: 0.9 }}
              dragSnapToOrigin
              onDragEnd={(_, info) => (info.offset.x > 72 || info.velocity.x > 500) && setSheetOpen(false)}
              className="absolute top-0 right-0 bottom-0 z-40 flex"
              style={{ transformOrigin: "right", touchAction: "pan-y" }}
            >
              {panel("shadow-pane")}
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </CommunityEmojiProvider>
  );
}

/** The channel's name and topic, and the buttons on the right. */
function ChannelHeader({
  community,
  channel,
  membersShown,
  onToggleMembers,
  searching,
  onSearch,
  pins,
}: {
  community: Community;
  channel: Channel;
  membersShown: boolean;
  onToggleMembers: () => void;
  searching?: boolean;
  onSearch?: () => void;
  /** The pinned button, in text channels. */
  pins?: { count: number; shown: boolean; toggle: () => void };
}) {
  const narrow = useNarrow();
  const menu = useContextMenu();
  const show = useCommunityAction();
  const { readChannel } = useCommunities.getState();
  const notifications = useChannelNotifications();
  // The same as the channel's right-click menu, plus what a phone's bar has no room for.
  const items = (): MenuItem[] => [
    ...(narrow && onSearch ? [{ label: "Search messages", icon: <Search />, run: onSearch }] : []),
    ...(narrow && pins ? [{ label: "Pinned messages", icon: <Pin />, run: pins.toggle }] : []),
    { label: "Mark as read", icon: <CheckCheck />, run: () => readChannel(community.id, channel.id) },
    ...notifications(community, channel),
    ...(may(community, "invite") ? [{ label: "Invite people", icon: <UserPlus />, run: () => show("invite", community.id) }] : []),
    ...(canManageChannels(community)
      ? [
          { label: channel.kind === "voice" ? "Voice channel settings" : "Channel settings", icon: <Settings />, run: () => show("channelSettings", community.id, channel.id) },
          { label: "Permissions", icon: <ShieldCheck />, run: () => show("permissions", community.id, channel.id) },
        ]
      : []),
  ];
  return (
    <PaneHeader>
      {menu.menu}
      {narrow && (
        <Button variant="ghost" size="bar" aria-label="Back to the channels" className="-ml-1 shrink-0" onClick={stepBack}>
          <ChevronLeft />
        </Button>
      )}
      <span className="tint-ink flex shrink-0 [&_svg]:size-[18px]" style={{ "--tint": community.color } as CSSProperties}>{channel.kind === "voice" ? <Volume2 /> : <Hash />}</span>
      <h2 className="truncate font-medium">{channel.name}</h2>
      {channel.muted && <BellOff aria-label="Muted" className="size-3.5 shrink-0 text-faint" />}
      {channel.topic && (
        <>
          <span aria-hidden className="hidden h-4 w-px shrink-0 bg-line-strong min-[900px]:block" />
          <p className="hidden min-w-0 flex-1 truncate text-[13px] text-muted min-[900px]:block" data-tooltip={channel.topic} data-tooltip-side="bottom">
            {channel.topic}
          </p>
        </>
      )}
      <span className="flex-1" />
      {onSearch && !narrow && (
        <Button
          variant="ghost"
          size="bar"
          aria-label="Search messages"
          aria-pressed={searching}
          data-tooltip="Search messages (Ctrl+F)"
          data-tooltip-side="bottom"
          onClick={onSearch}
        >
          <Search />
        </Button>
      )}
      {pins && !narrow && <PinsButton count={pins.count} pressed={pins.shown} onClick={pins.toggle} />}
      <Button
        variant="ghost"
        size="bar"
        aria-label={membersShown ? "Hide members" : "Show members"}
        aria-pressed={membersShown}
        data-tooltip={membersShown ? "Hide members" : "Show members"}
        data-tooltip-side="bottom"
        onClick={onToggleMembers}
      >
        <Users />
      </Button>
      <Button
        variant="ghost"
        size="bar"
        aria-label="More"
        aria-expanded={menu.expanded}
        data-tooltip="More"
        data-tooltip-side="bottom"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          menu.open(menuAtButton(e, r.right - 192, r.bottom + 4), items());
        }}
      >
        <MoreHorizontal />
      </Button>
    </PaneHeader>
  );
}

interface ChannelProps {
  community: Community;
  channel: Channel;
  membersShown: boolean;
  onToggleMembers: () => void;
}

interface TextChannelProps extends ChannelProps {
  pinsShown: boolean;
  onTogglePins: () => void;
}

function TextChannel({ community, channel, membersShown, onToggleMembers, pinsShown, onTogglePins }: TextChannelProps) {
  const narrow = useNarrow();
  const custom = useCommunityEmoji();
  const channelEmoji = useMemo(() => withCustomEmoji(composerEmoji, custom), [custom]);
  const profile = useProfile();
  const { list, failed, send, setPreview, hasOlder, loadOlder } = useChannelMessages(community, channel);
  const typingNames = useTypingNames(community, channel.id);
  const composer = useRef<HTMLTextAreaElement>(null);
  const [editing, setEditing] = useState<string | null>(null);
  // What you'd typed and who you were replying to stay when you switch channels.
  const draft = useDraft(channel.id);
  const updateDraft = useDrafts((s) => s.update);
  const replyTo = draft.replyTo;
  const setReplyTo = (m: Message | null) => updateDraft(channel.id, { replyTo: m });
  const [forwarding, setForwarding] = useState<Message | null>(null);
  const offline = !!community.offline;
  const outgoing = useOutgoingFiles(channel.id, composer);
  const gifs = useGifsAvailable();
  const { pins, pin } = useChannelPins(community, channel);

  const people = useCommunityPeople(community);
  const mentionable: Mentionable[] = community.members.filter((m) => m.id !== ME).map((m) => ({ id: m.id, name: m.name, color: m.color, avatar: people.get(m.id)?.avatar }));
  const moderator = useCanPin(community, channel);
  const canSend = may(community, "sendMessages", channel.id);
  const canAttach = canSend && may(community, "attachFiles", channel.id);
  const showDialog = useCommunityAction();
  // What search needs to know about the channel.
  const chat = useMemo<ChatSummary>(
    () => ({
      id: channel.id,
      kind: "group",
      title: `#${channel.name}`,
      members: community.members.filter((m) => m.id !== ME).map((m) => ({ ...memberContact(m), avatar: people.get(m.id)?.avatar ?? null })),
      lastMessage: null,
      groupCall: null,
      unread: 0,
      readUpTo: 0,
      ready: true,
      left: false,
      deletedBy: null,
      owner: null,
      grants: [],
      rights: { addPeople: false, removePeople: false, editGroup: false, deleteGroup: false, manage: false },
      request: false,
      invitedBy: null,
      closed: false,
      mutedUntil: null,
    }),
    [channel.id, channel.name, community.members, people],
  );

  // A community whose server searches: the channels you can see, for `in:`.
  const searchIn = useMemo(
    () => ({
      id: community.id,
      name: community.name,
      channels: Object.values(community.channels)
        .filter((c) => c.kind === "text" && may(community, "viewChannel", c.id))
        .map((c) => ({ id: c.id, name: c.name })),
    }),
    [community],
  );

  useEffect(() => {
    composer.current?.focus();
  }, []);

  // Where unread messages started when the channel opened: a "New messages"
  // divider sits there until you leave it. (This screen starts again for
  // each channel, so the count is the one from before opening it.)
  const [unreadAtOpen] = useState(channel.unread);
  const unreadAfter = useRef<number | null | undefined>(undefined);
  if (unreadAfter.current === undefined && list) {
    const first = unreadAtOpen > 0 ? list.filter((m) => !m.mine).at(-unreadAtOpen) : undefined;
    unreadAfter.current = first ? first.sentAt - 1 : null;
  }

  const { scroller, content, onScroll, jump, newBelow, readingBack, toLatest, searching, setSearching } = useChatScroll({
    id: channel.id,
    list,
    hasOlder,
    loadOlder,
    composer,
  });

  const place: LinkPlace = {
    send,
    setPreview,
    media: canAttach,
    onPreparing: outgoing.setPreparing,
    // The minute's grace is for a server whose clock is a little behind.
    onWaiting: (m) => void waitingLinks.push({ channel: channel.id, body: m.body, at: m.sentAt - 60_000 }),
  };
  useWaitingPreviews(channel.id, list, place);
  const submit = async (text: string) => {
    const replying = replyTo;
    setReplyTo(null);
    const files = await outgoing.take();
    await sendWithLinks({ text, replyTo: replying?.id ?? null, mentions: mentionsIn(text, people), files }, place);
  };
  // A GIF goes as a file, fetched through your mailbox server first.
  const sendGif = async (g: GifInfo) => {
    const file = await gifFile(g);
    const replying = replyTo;
    setReplyTo(null);
    await send({ text: "", replyTo: replying?.id ?? null, mentions: [], files: [file] }).catch(() => {});
  };
  const editLast = () => {
    const mine = [...(list ?? [])].reverse().find((m) => m.mine && !m.id.startsWith("local-") && m.body);
    if (mine) setEditing(mine.id);
  };

  return (
    <Pane main glow={community.color} className="relative min-w-0 flex-1">
      <DropOverlay shown={outgoing.dragging} to={`#${channel.name}`} note="Up to 10 files, 100 MB each. Everyone in the channel can see them." />
      <ForwardDialog message={forwarding} onClose={() => setForwarding(null)} />
      <ChannelHeader
        community={community}
        channel={channel}
        membersShown={membersShown}
        onToggleMembers={onToggleMembers}
        searching={searching}
        onSearch={() => setSearching((s) => !s)}
        pins={{ count: pins.length, shown: pinsShown, toggle: onTogglePins }}
      />
      <AnimatePresence initial={false}>
        {offline && (
          <motion.div key="offline" {...collapse} className="overflow-hidden">
            <CommunityOfflineBar community={community} />
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {searching && <ChatSearch chat={chat} community={community.canSearch ? searchIn : undefined} onClose={() => setSearching(false)} />}
      </AnimatePresence>

      <div ref={scroller} data-chat-scroller onScroll={onScroll} className="relative flex-1 overflow-y-auto pt-3 pb-6">
        <div ref={content}>
          {!list && !failed && (
            <div className="flex justify-center py-6">
              <Spinner />
            </div>
          )}
          {!list && failed && (
            <p className="px-6 py-10 text-center text-[13px] text-muted">
              {offline ? "Messages show again once the server is back." : "Couldn't load messages."}
            </p>
          )}
          {list && !hasOlder() && (
            <div className="mx-4 mb-4 flex flex-col items-start gap-2 pt-2">
              <IconTile size="lg" color={community.color}>
                <Hash />
              </IconTile>
              <h3 className="font-display text-xl font-semibold tracking-tight">Welcome to #{channel.name}</h3>
              <p className="text-[13px] text-muted">
                This is the start of <span className="font-medium text-fg">#{channel.name}</span> in {community.name}.{channel.topic ? ` ${/[\p{P}\p{Extended_Pictographic}]$/u.test(channel.topic) ? channel.topic : `${channel.topic}.`}` : ""}
              </p>
            </div>
          )}
          {list && hasOlder() && (
            <div className="flex justify-center py-2">
              <Spinner />
            </div>
          )}
          {list && profile && (
            <MessageList
              messages={list}
              unreadAfter={unreadAfter.current ?? null}
              me={profile.identityId}
              people={people}
              editing={editing}
              onEdit={(id, on) => setEditing(on ? id : null)}
              onReply={(m) => {
                setReplyTo(m);
                composer.current?.focus();
              }}
              onForward={setForwarding}
              onJump={jump}
              onPin={moderator && !offline ? pin : undefined}
              onReport={offline ? undefined : (m) => showDialog("report", community.id, `message:${m.id}:${m.authorId}`)}
              moderator={moderator}
              canCall={false}
              quiet={false}
            />
          )}
        </div>
      </div>

      <JumpToLatest newBelow={newBelow} readingBack={readingBack} onClick={toLatest} />
      <TypingLine names={typingNames} />
      <Composer
        key={channel.id}
        initialText={draft.text}
        onTextChange={(text) => text !== draft.text && updateDraft(channel.id, { text })}
        onTyping={LIVE ? (on) => on && void api.communityTyping(community.id, channel.id).catch(() => {}) : undefined}
        disabled={!canSend}
        ref={composer}
        placeholder={
          !canSend ? "You can't send messages in this channel" : narrow ? `#${channel.name}` : `Message #${channel.name}`
        }
        onSend={(t) => void submit(t)}
        canSendEmpty={outgoing.files.length > 0}
        people={mentionable}
        format={livePieces}
        emoji={channelEmoji}
        onPasteFiles={!canAttach ? undefined : outgoing.pasted}
        onEditLast={editLast}
        onEscape={() => setReplyTo(null)}
        tools={(insert) => (
          <ExpressionButtons onEmoji={insert} onGif={sendGif} gifs={gifs.shown && !offline ? gifs : undefined} />
        )}
        leading={!canAttach ? undefined : <AttachButton onPick={() => void outgoing.pick()} />}
        footer={outgoing.preparing ? "Preparing files…" : undefined}
        above={<ComposerAbove replyTo={replyTo} people={people} onStopReplying={() => setReplyTo(null)} outgoing={outgoing} />}
      />
    </Pane>
  );
}

/** A voice channel: its people and shared screens, and a button to join while you're not in it. */
function VoiceChannel({ community, channel, membersShown, onToggleMembers }: ChannelProps) {
  const people = useVoiceChannel(community, channel);
  const joined = useInChannel(channel.id);
  const call = useCall().data ?? null;
  const menu = useVoicePersonMenu(community, channel);
  return (
    <Pane main glow={community.color} className="min-w-0 flex-1">
      {menu.element}
      <ChannelHeader community={community} channel={channel} membersShown={membersShown} onToggleMembers={onToggleMembers} />
      <AnimatePresence initial={false}>
        {community.offline && (
          <motion.div key="offline" {...collapse} className="overflow-hidden">
            <CommunityOfflineBar community={community} />
          </motion.div>
        )}
      </AnimatePresence>
      {people.length === 0 ? (
        <div className="m-auto flex max-w-xs flex-col items-center gap-2 p-5 text-center">
          <IconTile color={community.color}>
            <Volume2 />
          </IconTile>
          <h3 className="font-display text-xl font-semibold tracking-tight">Nobody's here yet</h3>
          <p className="text-muted">Join, and anyone who comes in later will find you here.</p>
        </div>
      ) : (
        <VoiceStage community={community} channel={channel} people={people} menu={menu} call={joined ? call : null} />
      )}
      {!joined && (
        <div className="flex flex-col items-center gap-2 px-4 pt-1 pb-5">
          {!!channel.voiceLimit && (
            <p className="text-[13px] text-muted">
              {channel.voice.length} of {channel.voiceLimit} people are here.
            </p>
          )}
          <Button variant="primary" disabled={!!community.offline} onClick={() => void joinVoiceChannel(channel.id)}>
            <LogIn /> Join voice channel
          </Button>
        </div>
      )}
    </Pane>
  );
}
