/**
 * A channel in a community: a header with its name and topic, search and a
 * button for the members; then messages and the composer (the same ones
 * direct chats use), or, in a voice channel, a tile for each person in it.
 * The members panel sits beside it, or slides over it in a narrow window.
 */
import { useNarrow } from "../lib/narrow";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { CornerUpLeft, Hash, LogIn, LogOut, MicOff, PanelLeft, Search, Users, Volume2, X } from "@selfchat/ui/icons";
import { Button, Composer, Pane, PaneHeader, Spinner, TypingLine, cn, collapse, drawer, fade, sidePanel, type Mentionable } from "@selfchat/ui";
import { api, type ChatSummary, type Message } from "../core/api";
import { useMessages, useProfile, useSendMessage } from "../core/queries";
import { useCommunityMessages, useSendCommunityMessage } from "../core/community-queries";
import { LIVE, ME, memberContact, roleOf, useCommunities, type Community, type Channel } from "../core/communities";
import { useUi } from "../core/ui-store";
import { WIDE_FOR_MEMBERS, WIDE_FOR_CHANNELS, useMediaQuery } from "../lib/media-query";
import { EmojiButton } from "./emoji-button";
import { ForwardDialog } from "./forward-dialog";
import { MessageList, jumpTo } from "./message-list";
import { mentionsIn, type Person } from "./message";
import { ChatSearch } from "./search";
import { useProfileTrigger } from "./profile-card";
import { MembersPane } from "./community-members";
import { TalkingAvatar, joinVoiceChannel, leaveVoiceChannel, useInChannel, useVoiceChannel, type VoicePerson } from "./community-voice";

const members = sidePanel(240);

/** A channel's messages and how to send one, wherever the channel lives. */
interface ChannelMessages {
  list: Message[] | undefined;
  send: (text: string, replyTo: string | null, mentions: string[]) => void;
}

/** On a community server. */
function useServerChannel(community: Community, channel: Channel): ChannelMessages {
  const messages = useCommunityMessages(community.id, channel.id);
  const send = useSendCommunityMessage(community.id, channel.id);
  return {
    list: messages.data,
    send: (text, replyTo) => send.mutate({ text, replyTo, nonce: crypto.randomUUID() }),
  };
}

/** The browser preview's sample channels, kept like chats. */
function useSampleChannel(_community: Community, channel: Channel): ChannelMessages {
  const messages = useMessages(channel.id);
  const send = useSendMessage(channel.id);
  return {
    list: messages.data,
    send: (body, replyTo, mentions) => send.mutate({ body, options: { replyTo, mentions, files: [] } }),
  };
}

// Chosen once: the app never switches between the two while it runs.
const useChannelMessages = LIVE ? useServerChannel : useSampleChannel;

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
  useEffect(() => open(community.id, channel.id), [community.id, channel.id, open]);

  const wide = useMediaQuery(WIDE_FOR_MEMBERS);
  const dockedOpen = useUi((s) => s.membersOpen);
  const toggleDocked = useUi((s) => s.toggleMembers);
  const [sheetOpen, setSheetOpen] = useState(false);
  // The members panel hides first in a narrow window; it opens over the channel instead.
  useEffect(() => {
    if (wide) setSheetOpen(false);
  }, [wide]);
  useEffect(() => setSheetOpen(false), [channel.id]);
  const shown = wide ? dockedOpen : sheetOpen;
  const toggle = () => (wide ? toggleDocked() : setSheetOpen((s) => !s));

  return (
    <>
      {channel.kind === "voice" ? (
        <VoiceChannel community={community} channel={channel} membersShown={shown} onToggleMembers={toggle} />
      ) : (
        <TextChannel community={community} channel={channel} membersShown={shown} onToggleMembers={toggle} />
      )}
      <AnimatePresence initial={false}>
        {wide && dockedOpen && (
          <motion.div key="members" {...members.panel} className="flex shrink-0 overflow-hidden">
            <motion.div {...members.content} className="flex w-[240px] shrink-0">
              <MembersPane community={community} />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {!wide && sheetOpen && (
          <>
            <motion.div key="backdrop" {...fade} className="absolute inset-0 z-30 rounded-[14px] bg-black/45" onClick={() => setSheetOpen(false)} />
            <motion.div key="sheet" {...sheet} className="absolute top-0 right-0 bottom-0 z-40 flex" style={{ transformOrigin: "right" }}>
              <MembersPane community={community} className="shadow-pane" />
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </>
  );
}

/** The channel's name and topic, and the buttons on the right. */
function ChannelHeader({
  channel,
  membersShown,
  onToggleMembers,
  searching,
  onSearch,
}: {
  channel: Channel;
  membersShown: boolean;
  onToggleMembers: () => void;
  searching?: boolean;
  onSearch?: () => void;
}) {
  const docked = useMediaQuery(WIDE_FOR_CHANNELS);
  const setChannelsOpen = useUi((s) => s.setChannelsOpen);
  return (
    <PaneHeader>
      {!docked && (
        <Button variant="ghost" size="icon-sm" aria-label="Show channels" data-tooltip="Show channels" data-tooltip-side="bottom" onClick={() => setChannelsOpen(true)}>
          <PanelLeft />
        </Button>
      )}
      <span className="flex shrink-0 text-faint [&_svg]:size-[18px]">{channel.kind === "voice" ? <Volume2 /> : <Hash />}</span>
      <h2 className="truncate font-medium">{channel.name}</h2>
      {channel.topic && (
        <>
          <span aria-hidden className="hidden h-4 w-px shrink-0 bg-line-strong min-[900px]:block" />
          <p className="hidden min-w-0 flex-1 truncate text-[13px] text-muted min-[900px]:block" data-tooltip={channel.topic} data-tooltip-side="bottom">
            {channel.topic}
          </p>
        </>
      )}
      <span className="flex-1" />
      {onSearch && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Search messages"
          aria-pressed={searching}
          data-tooltip="Search messages"
          data-tooltip-side="bottom"
          onClick={onSearch}
        >
          <Search />
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={membersShown ? "Hide members" : "Show members"}
        aria-pressed={membersShown}
        data-tooltip={membersShown ? "Hide members" : "Show members"}
        data-tooltip-side="bottom"
        className={cn(membersShown && "bg-hover text-fg")}
        onClick={onToggleMembers}
      >
        <Users />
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

function TextChannel({ community, channel, membersShown, onToggleMembers }: ChannelProps) {
  const narrow = useNarrow();
  const profile = useProfile();
  const { list, send } = useChannelMessages(community, channel);
  const typingNames = useTypingNames(community, channel.id);
  const scroller = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [forwarding, setForwarding] = useState<Message | null>(null);
  const [searching, setSearching] = useState(false);
  const meIdentity = profile?.identityId;

  // Everyone in the community, with you under your own identity.
  const people = useMemo(() => {
    const map = new Map<string, Person>();
    for (const m of community.members) map.set(m.id === ME ? (meIdentity ?? ME) : m.id, { name: m.name, color: m.color, avatar: null });
    if (profile) map.set(profile.identityId, profile);
    return map;
  }, [community.members, profile, meIdentity]);
  const mentionable: Mentionable[] = community.members.filter((m) => m.id !== ME).map((m) => ({ id: m.id, name: m.name, color: m.color }));
  const me = community.members.find((m) => m.id === community.me);
  const myRole = me && roleOf(community, me);
  const moderator = !!myRole && (!!myRole.owner || myRole.id === "moderator");
  // What search needs to know about the channel.
  const chat = useMemo<ChatSummary>(
    () => ({
      id: channel.id,
      kind: "group",
      title: `#${channel.name}`,
      members: community.members.filter((m) => m.id !== ME).map((m) => memberContact(m)),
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
    [channel.id, channel.name, community.members],
  );

  useEffect(() => {
    composer.current?.focus();
    setEditing(null);
    setReplyTo(null);
    setSearching(false);
  }, [channel.id]);

  // Stay at the bottom as messages arrive.
  const last = list?.at(-1)?.id;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [channel.id, last]);

  // A result picked in search.
  const jump = useUi((s) => s.jump);
  const clearJump = useUi((s) => s.jumpTo);
  useEffect(() => {
    if (!jump || jump.chatId !== channel.id || !list) return;
    clearJump(null);
    requestAnimationFrame(() => jumpTo(jump.id));
  }, [jump, channel.id, list, clearJump]);

  const submit = (text: string) => {
    const replying = replyTo;
    setReplyTo(null);
    send(text, replying?.id ?? null, mentionsIn(text, people));
  };
  const editLast = () => {
    const mine = [...(list ?? [])].reverse().find((m) => m.mine && !m.id.startsWith("local-") && m.body);
    if (mine) setEditing(mine.id);
  };

  return (
    <Pane className="relative min-w-0 flex-1">
      <ForwardDialog message={forwarding} onClose={() => setForwarding(null)} />
      <ChannelHeader channel={channel} membersShown={membersShown} onToggleMembers={onToggleMembers} searching={searching} onSearch={() => setSearching((s) => !s)} />
      <AnimatePresence initial={false}>{searching && <ChatSearch chat={chat} onClose={() => setSearching(false)} />}</AnimatePresence>

      <div ref={scroller} className="relative flex-1 overflow-y-auto pt-3 pb-6">
        {!list && (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        )}
        {list && (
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
        {list && profile && (
          <MessageList
            messages={list}
            unreadAfter={null}
            me={profile.identityId}
            people={people}
            editing={editing}
            onEdit={(id, on) => setEditing(on ? id : null)}
            onReply={(m) => {
              setReplyTo(m);
              composer.current?.focus();
            }}
            onForward={setForwarding}
            onJump={jumpTo}
            moderator={moderator}
            canCall={false}
            quiet={false}
          />
        )}
      </div>

      <TypingLine names={typingNames} />
      <Composer
        key={channel.id}
        onTyping={LIVE ? (on) => on && void api.communityTyping(community.id, channel.id).catch(() => {}) : undefined}
        disabled={community.offline}
        ref={composer}
        placeholder={narrow ? `#${channel.name}` : `Message #${channel.name}`}
        onSend={submit}
        people={mentionable}
        onEditLast={editLast}
        onEscape={() => setReplyTo(null)}
        tools={(insert) => <EmojiButton onPick={insert} className="size-9" />}
        above={
          <AnimatePresence initial={false}>
            {replyTo && (
              <motion.div key="reply" {...collapse} className="overflow-hidden border-b border-line">
                <div className="flex items-center gap-2 px-3 py-1.5 text-[12.5px] text-muted">
                  <CornerUpLeft className="size-3.5 shrink-0 -scale-x-100" />
                  <span className="truncate">
                    Replying to <span className="font-medium text-fg">{replyTo.mine ? "yourself" : (people.get(replyTo.authorId)?.name ?? "Someone")}</span>
                    {replyTo.body && <span className="text-faint"> — {replyTo.body.slice(0, 80)}</span>}
                  </span>
                  <button
                    type="button"
                    aria-label="Stop replying"
                    data-tooltip="Stop replying (Esc)"
                    onClick={() => setReplyTo(null)}
                    className="ml-auto rounded-md p-0.5 text-faint hover:bg-hover hover:text-fg"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        }
      />
    </Pane>
  );
}

/** A voice channel: a tile for each person in it, and a button to join or leave. */
function VoiceChannel({ community, channel, membersShown, onToggleMembers }: ChannelProps) {
  const people = useVoiceChannel(community, channel);
  const joined = useInChannel(channel.id);
  return (
    <Pane className="min-w-0 flex-1">
      <ChannelHeader channel={channel} membersShown={membersShown} onToggleMembers={onToggleMembers} />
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
                <VoiceTile key={p.id} person={p} />
              ))}
            </AnimatePresence>
          </ul>
        )}
      </div>
      <div className="flex flex-col items-center gap-2 border-t border-line px-4 py-4">
        {joined ? (
          <>
            <p className="text-[13px] text-muted">You're in {channel.name}. Mute, turn off sound or leave from the controls in the bottom left.</p>
            <Button variant="danger" onClick={leaveVoiceChannel}>
              <LogOut /> Leave voice channel
            </Button>
          </>
        ) : (
          <Button variant="primary" onClick={() => void joinVoiceChannel(channel.id)}>
            <LogIn /> Join voice channel
          </Button>
        )}
      </div>
    </Pane>
  );
}

function VoiceTile({ person: p }: { person: VoicePerson }) {
  const profile = useProfile();
  const trigger = useProfileTrigger(p.you ? profile?.identityId : p.id);
  return (
    <motion.li
      layout="position"
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96 }}
      className={cn("flex flex-col items-center gap-3 rounded-2xl border bg-surface px-3 py-5", p.talking ? "border-success/60" : "border-line")}
    >
      <span {...trigger} aria-label={`${p.name}'s profile`} className="relative flex cursor-pointer rounded-[27px]">
        <TalkingAvatar person={p} size="xl" />
        {p.muted && (
          <span aria-label="Microphone off" className="absolute -right-1 -bottom-1 flex size-6 items-center justify-center rounded-full bg-danger text-white ring-[3px] ring-surface">
            <MicOff className="size-3.5" />
          </span>
        )}
      </span>
      <span className="max-w-full truncate text-[13.5px] font-medium">
        {p.name}
        {p.you && <span className="font-normal text-faint"> (you)</span>}
      </span>
    </motion.li>
  );
}

