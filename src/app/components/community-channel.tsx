/**
 * A channel in a community: a header with its name and topic, search and
 * buttons for pinned messages and the members; then messages and the
 * composer (the same ones direct chats use, with files, pictures and GIFs),
 * or, in a voice channel, a tile for each person in it. The members or
 * pinned panel sits beside it, or slides over it in a narrow window.
 */
import { ActivityControls, GameDetails, LiveBadge } from "./game-activity";
import { watchStream } from "./call";
import { useNarrow } from "../lib/narrow";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { Bell, BellOff, CheckCheck, Hash, LogIn, LogOut, MicOff, MoreHorizontal, PanelLeft, Pin, Search, Settings, ShieldCheck, UserPlus, Users, Volume2, VolumeOff } from "@selfchat/ui/icons";
import { Button, Composer, Pane, PaneHeader, Spinner, TypingLine, cn, collapse, drawer, fade, sidePanel, type Mentionable } from "@selfchat/ui";
import { api, type ChatSummary, type GifInfo, type Message, type OutgoingFile, type PinnedMessage } from "../core/api";
import { hasOlder, useContactPictures, useLoadOlder, useMessages, usePinMessage, usePinned, useProfile, useSendMessage } from "../core/queries";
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
import { WIDE_FOR_MEMBERS, WIDE_FOR_CHANNELS, useMediaQuery } from "../lib/media-query";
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
import { CommunityOfflineBar } from "./community-offline";
import { useCommunityAction } from "./community-dialogs";
import { useContextMenu, type MenuItem } from "./people";
import { mentionsIn, type Person } from "./message";
import { ChatSearch } from "./search";
import { useProfileTrigger } from "./profile-card";
import { MembersPane } from "./community-members";
import { TalkingAvatar, joinVoiceChannel, leaveVoiceChannel, useInChannel, useVoiceChannel, useVoicePersonMenu, type VoicePerson } from "./community-voice";
import { menuAtButton, type MenuPoint } from "../lib/menu-point";

const members = sidePanel(240);

/** A channel's messages and how to send one, wherever the channel lives. */
interface ChannelMessages {
  list: Message[] | undefined;
  /** Couldn't be read: its server didn't answer. */
  failed: boolean;
  send: (text: string, replyTo: string | null, mentions: string[], files: OutgoingFile[]) => void;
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
    send: (text, replyTo, mentions, files) => send.mutate({ text, replyTo, nonce: crypto.randomUUID(), files, mentions }),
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
    send: (body, replyTo, mentions, files) => send.mutate({ body, options: { replyTo, mentions, files } }),
    hasOlder: () => hasOlder(channel.id),
    loadOlder,
  };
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
            <motion.div key="sheet" {...sheet} className="absolute top-0 right-0 bottom-0 z-40 flex" style={{ transformOrigin: "right" }}>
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
  const docked = useMediaQuery(WIDE_FOR_CHANNELS);
  const narrow = useNarrow();
  const setChannelsOpen = useUi((s) => s.setChannelsOpen);
  const menu = useContextMenu();
  const show = useCommunityAction();
  const { readChannel, setChannelMuted } = useCommunities.getState();
  // The same as the channel's right-click menu, plus what a phone's bar has no room for.
  const items = (): MenuItem[] => [
    ...(narrow && onSearch ? [{ label: "Search messages", icon: <Search />, run: onSearch }] : []),
    ...(narrow && pins ? [{ label: "Pinned messages", icon: <Pin />, run: pins.toggle }] : []),
    { label: "Mark as read", icon: <CheckCheck />, run: () => readChannel(community.id, channel.id) },
    channel.muted
      ? { label: "Unmute channel", icon: <Bell />, run: () => setChannelMuted(community.id, channel.id, false) }
      : { label: "Mute channel", icon: <BellOff />, run: () => setChannelMuted(community.id, channel.id, true) },
    { label: "Notification settings", icon: <Bell />, run: () => show("notifications", community.id) },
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
      {!docked && (
        <Button variant="ghost" size="bar" aria-label="Show channels" data-tooltip="Show channels" data-tooltip-side="bottom" onClick={() => setChannelsOpen(true)}>
          <PanelLeft />
        </Button>
      )}
      <span className="flex shrink-0 text-faint [&_svg]:size-[18px]">{channel.kind === "voice" ? <Volume2 /> : <Hash />}</span>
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
        className={cn(membersShown && "bg-hover text-fg")}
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

/** Shown in place of the message box while the community's server isn't answering. */
const OFFLINE_PLACEHOLDER = "You can send again once the server is back";

function TextChannel({ community, channel, membersShown, onToggleMembers, pinsShown, onTogglePins }: TextChannelProps) {
  const narrow = useNarrow();
  const custom = useCommunityEmoji();
  const channelEmoji = useMemo(() => withCustomEmoji(composerEmoji, custom), [custom]);
  const profile = useProfile();
  const { list, failed, send, hasOlder, loadOlder } = useChannelMessages(community, channel);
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
  const outgoing = useOutgoingFiles(channel.id, composer, !offline);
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

  const submit = async (text: string) => {
    const replying = replyTo;
    setReplyTo(null);
    const files = await outgoing.take();
    send(text, replying?.id ?? null, mentionsIn(text, people), files);
  };
  // A GIF goes as a file, fetched through your mailbox server first.
  const sendGif = async (g: GifInfo) => {
    const file = await gifFile(g);
    const replying = replyTo;
    setReplyTo(null);
    send("", replying?.id ?? null, [], [file]);
  };
  const editLast = () => {
    const mine = [...(list ?? [])].reverse().find((m) => m.mine && !m.id.startsWith("local-") && m.body);
    if (mine) setEditing(mine.id);
  };

  return (
    <Pane className="relative min-w-0 flex-1">
      <DropOverlay shown={outgoing.dragging && !offline} to={`#${channel.name}`} note="Up to 10 files, 100 MB each. Everyone in the channel can see them." />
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
              <span className="flex size-14 items-center justify-center rounded-[19px] bg-surface-2 text-muted">
                <Hash className="size-7" />
              </span>
              <h3 className="font-display text-xl font-semibold tracking-tight">Welcome to #{channel.name}</h3>
              <p className="text-[13px] text-muted">
                This is the start of <span className="font-medium text-fg">#{channel.name}</span> in {community.name}.{channel.topic ? ` ${channel.topic}.` : ""}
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
        disabled={offline || !canSend}
        ref={composer}
        placeholder={
          offline ? OFFLINE_PLACEHOLDER : !canSend ? "You can't send messages in this channel" : narrow ? `#${channel.name}` : `Message #${channel.name}`
        }
        onSend={(t) => void submit(t)}
        canSendEmpty={outgoing.files.length > 0}
        people={mentionable}
        format={livePieces}
        emoji={channelEmoji}
        onPasteFiles={offline || !canAttach ? undefined : outgoing.pasted}
        onEditLast={editLast}
        onEscape={() => setReplyTo(null)}
        tools={(insert) => (
          <ExpressionButtons onEmoji={insert} onGif={sendGif} gifs={gifs.shown && !offline ? gifs : undefined} />
        )}
        leading={offline || !canAttach ? undefined : <AttachButton onPick={() => void outgoing.pick()} />}
        footer={outgoing.preparing ? "Preparing files…" : undefined}
        above={<ComposerAbove replyTo={replyTo} people={people} onStopReplying={() => setReplyTo(null)} outgoing={outgoing} />}
      />
    </Pane>
  );
}

/** A voice channel: a tile for each person in it, and a button to join or leave. */
function VoiceChannel({ community, channel, membersShown, onToggleMembers }: ChannelProps) {
  const people = useVoiceChannel(community, channel);
  const joined = useInChannel(channel.id);
  const menu = useVoicePersonMenu(community, channel);
  return (
    <Pane className="min-w-0 flex-1">
      {menu.element}
      <ChannelHeader community={community} channel={channel} membersShown={membersShown} onToggleMembers={onToggleMembers} />
      <AnimatePresence initial={false}>
        {community.offline && (
          <motion.div key="offline" {...collapse} className="overflow-hidden">
            <CommunityOfflineBar community={community} />
          </motion.div>
        )}
      </AnimatePresence>
      <div className="flex flex-1 flex-col overflow-y-auto p-5">
        {people.length === 0 ? (
          <div className="m-auto flex max-w-xs flex-col items-center gap-2 text-center">
            <span className="flex size-12 items-center justify-center rounded-2xl bg-surface-2 text-muted">
              <Volume2 className="size-5" />
            </span>
            <h3 className="font-display text-xl font-semibold tracking-tight">Nobody's here yet</h3>
            <p className="text-muted">Join, and anyone who comes in later will find you here.</p>
          </div>
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3" aria-label={`In ${channel.name}`}>
            <AnimatePresence initial={false}>
              {people.map((p) => (
                <VoiceTile source={menu.source} key={p.id} person={p} onMenu={(e) => menu.open(e, p)} />
              ))}
            </AnimatePresence>
          </ul>
        )}
      </div>
      <div className="flex flex-col items-center gap-2 border-t border-line px-4 py-4">
        {joined ? (
          <>
            <p className="text-[13px] text-muted">You're in {channel.name}. Mute, turn off sound or leave from the controls in the bottom left. Right-click someone for their volume.</p>
            <ActivityControls key={channel.id} channel={channel.id} />
            <Button variant="danger" onClick={leaveVoiceChannel}>
              <LogOut /> Leave voice channel
            </Button>
          </>
        ) : (
          <>
            {!!channel.voiceLimit && (
              <p className="text-[13px] text-muted">
                {channel.voice.length} of {channel.voiceLimit} people are here.
              </p>
            )}
            <Button variant="primary" disabled={!!community.offline} onClick={() => void joinVoiceChannel(channel.id)}>
              <LogIn /> Join voice channel
            </Button>
          </>
        )}
      </div>
    </Pane>
  );
}

function VoiceTile({ person: p, onMenu, source }: { source: ReturnType<typeof useVoicePersonMenu>["source"]; person: VoicePerson; onMenu: (e: MenuPoint) => void }) {
  const profile = useProfile();
  const trigger = useProfileTrigger(p.you ? profile?.identityId : p.id);
  return (
    <motion.li
      {...source(p)}
      layout="position"
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96 }}
      tabIndex={0}
      aria-label={p.you ? `${p.name} (you)` : p.name}
      onContextMenu={onMenu}
      onKeyDown={(e) => {
        if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
        const r = e.currentTarget.getBoundingClientRect();
        onMenu(menuAtButton(e, r.left + r.width / 2, r.bottom - 12));
      }}
      className={cn("flex flex-col items-center gap-3 rounded-2xl border bg-surface px-3 py-5", p.talking ? "border-success/60" : "border-line")}
    >
      <span {...trigger} aria-label={`${p.name}'s profile`} className="relative flex cursor-pointer rounded-[27px]">
        <TalkingAvatar person={p} size="xl" />
        {p.deafened && <span className="absolute -bottom-1 -left-1 flex size-6 items-center justify-center rounded-full bg-surface-2 text-fg ring-2 ring-surface"><VolumeOff aria-label="Sound off" className="size-3.5" /></span>}
        {(p.muted || p.silenced) && (
          <span
            aria-label={p.silenced ? "Microphone turned off by a moderator" : "Microphone off"}
            data-tooltip={p.silenced ? "A moderator turned off their microphone" : undefined}
            className="absolute -right-1 -bottom-1 flex size-6 items-center justify-center rounded-full bg-danger text-white ring-[3px] ring-surface"
          >
            <MicOff className="size-3.5" />
          </span>
        )}
      </span>
      <span className="max-w-full truncate text-[13.5px] font-medium">
        {p.name}
        {p.you && <span className="font-normal text-faint"> (you)</span>}
      </span>
      {p.live && <LiveBadge />}
      {p.live && !p.you && <Button size="sm" onClick={() => watchStream(p.id)}>Watch stream</Button>}
      {p.game && <GameDetails game={p.game} you={p.you} />}
    </motion.li>
  );
}

