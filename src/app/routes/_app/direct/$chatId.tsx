import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown, CornerUpLeft, Crown, MoreHorizontal, Search, File, FileText, Film, SlidersHorizontal, Lock, LogOut, PanelRight, PanelRightClose, Paperclip, Pencil, Phone, Pin, PinOff, ShieldCheck, Ban, Trash2, Upload, UserMinus, UserPlus, Video, X } from "@selfchat/ui/icons";
import { AnimatePresence, motion } from "motion/react";
import { Avatar, Button, Checkbox, Composer, Dialog, Input, Pane, PaneHeader, Shimmer, Spinner, Switch, TypingLine, cn, collapse, sidePanel, fade, pop, popDown, popUp, type Mentionable } from "@selfchat/ui";
import { EmojiButton } from "../../../components/emoji-button";
import { GifButton, gifFull, useGifsAvailable } from "../../../components/gif-button";
import { mentionsIn, type Person } from "../../../components/message";
import { ForwardDialog } from "../../../components/forward-dialog";
import { MessageInfoDialog } from "../../../components/message-info";
import { personItems, useContextMenu, usePeopleActions, type MenuItem } from "../../../components/people";
import { PresenceLabel } from "../../../components/presence-label";
import { useProfileTrigger } from "../../../components/profile-card";
import { statusText } from "../../../components/custom-status";
import { api, errorMessage, type ChatPath, type ChatSummary, type Contact, type GifInfo, type Message, type OutgoingFile } from "../../../core/api";
import { addLinkPreview, downloadLinkFile, mediaLink } from "../../../lib/link-preview";
import { formatSize } from "../../../lib/images";
import { fromBlobs, fromPaths, prepare, type Pending } from "../../../lib/outgoing";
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
import { isMacDesktop } from "../../../lib/platform";
import { dayLabel, longDate } from "../../../lib/format";
import { BackToChats, ChatAvatar, endedText } from "../direct";
import { groupEnd, useChatItems } from "../../../components/chat-actions";
import { ChatSearch } from "../../../components/search";
import { FriendHoldsMine } from "../../../components/mailbox-friends";
import { JoinCall, startCall } from "../../../components/call";
import { CAN_DO_VIDEO } from "../../../lib/video-codec";
import { MessageList, jumpTo } from "../../../components/message-list";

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
      <Pane className="flex-1 items-center justify-center">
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
          // In a narrow window the chat keeps the room; details come back when it's wider.
          // On a phone they cover the screen instead, and close back to the chat.
          <motion.div
            key="details"
            {...details.panel}
            className="flex shrink-0 overflow-hidden md:max-[1040px]:hidden max-md:fixed max-md:inset-0 max-md:z-40 max-md:w-full! max-md:bg-ground max-md:p-2"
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
  const scroller = useRef<HTMLDivElement>(null);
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
  const files = draft.files;
  const setReplyTo = (m: Message | null) => updateDraft(chat.id, { replyTo: m });
  const setFiles = (f: Pending[] | ((was: Pending[]) => Pending[])) =>
    updateDraft(chat.id, (d) => ({ files: typeof f === "function" ? f(d.files) : f }));
  const [editing, setEditing] = useState<string | null>(null);
  const [forwarding, setForwarding] = useState<Message | null>(null);
  const [infoFor, setInfoFor] = useState<Message | null>(null);
  const [dragging, setDragging] = useState(false);
  const [original, setOriginal] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const settings = useAppState().data?.settings;

  const people = useMemo(() => {
    const map = new Map<string, Person>(chat.members.map((m) => [m.identityId, m]));
    if (profile) map.set(profile.identityId, profile);
    return map;
  }, [chat.members, profile]);
  const mentionable: Mentionable[] = chat.members.map((m) => ({ id: m.identityId, name: m.name, color: m.color, avatar: m.avatar }));

  useEffect(() => {
    composer.current?.focus();
    setEditing(null);
    // Files kept from before a restart: get them ready again.
    const { paths } = useDrafts.getState().drafts[chat.id] ?? { paths: [] };
    if (paths.length) {
      updateDraft(chat.id, { paths: [] });
      void fromPaths(paths)
        .then((more) => updateDraft(chat.id, (d) => ({ files: [...d.files, ...more].slice(0, 10) })))
        .catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.id]);

  // Files dropped anywhere on the window go to this chat.
  useEffect(
    () =>
      api.onFileDrop((e) => {
        if (e.type === "over") setDragging(true);
        else if (e.type === "leave") setDragging(false);
        else if (e.type === "drop") {
          setDragging(false);
          void fromPaths(e.paths).then(addFiles);
        }
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chat.id],
  );

  // Files you picked, dropped or pasted: the cursor goes to the message box,
  // so Enter sends them (the file dialog leaves focus on the paperclip).
  const addFiles = (more: Pending[]) => {
    setFiles((f) => [...f, ...more].slice(0, 10));
    if (more.length) requestAnimationFrame(() => composer.current?.focus());
  };
  // Back to the window with files waiting to send: the cursor goes to the
  // message box, unless you were typing somewhere else.
  const filesWaiting = files.length > 0;
  useEffect(() => {
    if (!filesWaiting) return;
    const back = () => {
      const at = document.activeElement;
      const typing = at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement || (at as HTMLElement | null)?.isContentEditable;
      if (!typing && !document.querySelector("[role='dialog']")) composer.current?.focus();
    };
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [filesWaiting]);

  const pasted = (list: File[]) => addFiles(fromBlobs(list.filter((f) => f.size <= 100 * 1024 * 1024)));

  const submit = async (text: string) => {
    const waiting = files;
    const replying = replyTo;
    setReplyTo(null);
    setFiles([]);
    let prepared: OutgoingFile[] = [];
    if (waiting.length) {
      setPreparing(true);
      const maxPx = settings?.photoMaxPx ?? 2560;
      prepared = await Promise.all(waiting.map((f) => prepare(f, { original, maxPx })));
      waiting.forEach((f) => f.blob && f.preview && URL.revokeObjectURL(f.preview));
      setPreparing(false);
    }
    // Only a link to a GIF or a video: send the file itself, so it plays
    // in the chat, instead of the link. If it can't be fetched, the link goes.
    const media = prepared.length === 0 ? mediaLink(text) : null;
    if (media) {
      setPreparing(true);
      const file = await downloadLinkFile(media).catch(() => null);
      setPreparing(false);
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
    const url = await gifFull(g);
    const [head, data] = url.split(",", 2);
    const mime = /^data:([^;]+)/.exec(head)?.[1] ?? "image/gif";
    const name = `${g.title.replace(/[\/:*?"<>|]+/g, " ").trim().slice(0, 60) || "GIF"}.${mime === "image/gif" ? "gif" : "webp"}`;
    const replying = replyTo;
    setReplyTo(null);
    send.mutate({
      body: "",
      options: { replyTo: replying?.id ?? null, mentions: [], files: [{ path: null, data, name, mime, width: g.width || null, height: g.height || null }] },
    });
  };

  const editLast = () => {
    const last = [...(messages.data ?? [])].reverse().find((m) => m.mine && !m.id.startsWith("local-") && m.body);
    if (last) setEditing(last.id);
  };

  // Going to an older message (a reply, a pin, search) offers the way back
  // to the newest, even when it's less than a screen up.
  const jumpedBack = useRef(false);
  const jump = (id: string) => {
    jumpedBack.current = true;
    jumpTo(id);
  };
  const actions = usePeopleActions();
  // The other person in a direct chat.
  const other = chat.kind === "direct" ? chat.members[0] : undefined;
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

  // Scrolling: open at the divider (or the bottom), follow new messages
  // while you're at the bottom, load older ones near the top, and offer a
  // way back down once you've scrolled up a screen or new ones arrive.
  const loadOlder = useLoadOlder(chat.id);
  const atBottom = useRef(true);
  const opened = useRef<string | null>(null);
  const lastSeen = useRef<string | undefined>(undefined);
  const keep = useRef<{ height: number; top: number } | null>(null);
  const loadingOlder = useRef(false);
  const [newBelow, setNewBelow] = useState(0);
  const [readingBack, setReadingBack] = useState(false);
  const list = messages.data;
  const lastId = list?.at(-1)?.id;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !list) return;
    if (keep.current) {
      el.scrollTop = el.scrollHeight - keep.current.height + keep.current.top;
      keep.current = null;
    } else if (opened.current !== chat.id) {
      opened.current = chat.id;
      const divider = el.querySelector<HTMLElement>("[data-unread-divider]");
      el.scrollTop = divider ? divider.offsetTop - 12 : el.scrollHeight;
      atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      jumpedBack.current = false;
      setNewBelow(0);
      setReadingBack(false);
    } else if (lastId !== lastSeen.current) {
      if (atBottom.current || list.at(-1)?.mine) {
        el.scrollTop = el.scrollHeight;
        setNewBelow(0);
      } else {
        setNewBelow((n) => n + 1);
      }
    }
    lastSeen.current = lastId;
  }, [list, lastId, chat.id]);

  // Pictures, GIFs, videos and link previews load after the chat opens and
  // make it taller. While you're at the bottom, stay there as they do, and
  // when the chat itself gets shorter (the message box grows): otherwise
  // the newest messages end up below the window.
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current;
    const inner = content.current;
    if (!el || !inner) return;
    const stay = new ResizeObserver(() => {
      if (atBottom.current && !keep.current) el.scrollTop = el.scrollHeight;
    });
    stay.observe(inner);
    stay.observe(el);
    return () => stay.disconnect();
  }, [chat.id]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const below = el.scrollHeight - el.scrollTop - el.clientHeight;
    atBottom.current = below < 80;
    if (atBottom.current) {
      jumpedBack.current = false;
      setNewBelow(0);
    }
    setReadingBack(!atBottom.current && (below > el.clientHeight || jumpedBack.current));
    if (el.scrollTop < 400 && hasOlder(chat.id) && !loadingOlder.current) {
      loadingOlder.current = true;
      keep.current = { height: el.scrollHeight, top: el.scrollTop };
      void loadOlder().finally(() => {
        loadingOlder.current = false;
        requestAnimationFrame(() => (keep.current = null));
      });
    }
  };

  // Showing a message from search: load back to it if needed, then go there.
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    setSearching(false);
  }, [chat.id]);
  const jumpTarget = useUi((s) => s.jump);
  const clearJump = useUi((s) => s.jumpTo);
  useEffect(() => {
    if (!jumpTarget || jumpTarget.chatId !== chat.id || !list) return;
    const target = jumpTarget;
    clearJump(null);
    void (async () => {
      if (!list.some((m) => m.id === target.id) && hasOlder(chat.id)) await loadOlder(target.sentAt);
      requestAnimationFrame(() => jump(target.id));
    })();
  }, [jumpTarget, chat.id, list]); // eslint-disable-line react-hooks/exhaustive-deps
  // Edit › Find in the Mac's menu bar.
  // Only asks made while this chat is open count, not one from before.
  const findAsked = useUi((s) => s.findAsked);
  const findSeen = useRef(findAsked);
  useEffect(() => {
    if (findAsked === findSeen.current) return;
    findSeen.current = findAsked;
    setSearching(true);
  }, [findAsked]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setSearching(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const toLatest = () => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    jumpedBack.current = false;
    setNewBelow(0);
    setReadingBack(false);
  };
  // View › Jump to latest, ⌘J / Ctrl+J, and End while the message box is
  // empty (or nothing you can type in has the cursor).
  const latestAsked = useUi((s) => s.latestAsked);
  const latestSeen = useRef(latestAsked);
  useEffect(() => {
    if (latestAsked === latestSeen.current) return;
    latestSeen.current = latestAsked;
    toLatest();
  }, [latestAsked]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "j") {
        e.preventDefault();
        useUi.getState().jumpToLatest();
        return;
      }
      if (e.key !== "End" || mod || e.shiftKey || e.altKey) return;
      const at = document.activeElement as HTMLElement | null;
      const box = composer.current;
      const typing = at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement || !!at?.isContentEditable;
      if (typing && !(at === box && box?.value === "")) return;
      if (document.querySelector("[role='dialog'], [role='menu']")) return;
      e.preventDefault();
      useUi.getState().jumpToLatest();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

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
    <Pane className="relative min-w-0 flex-1">
      <AnimatePresence>
      {dragging && !chat.left && (
        <motion.div {...fade} className="pointer-events-none absolute inset-3 z-40 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-volt bg-ground/85 text-center">
          <Upload className="size-8 text-volt-text" />
          <p className="font-display text-xl font-semibold">Drop to send to {name}</p>
          <p className="text-[13px] text-muted">Up to 10 files, 100 MB each, end-to-end encrypted.</p>
        </motion.div>
      )}
      </AnimatePresence>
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
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-medium">{name}</h2>
          <p className="flex min-w-0 items-center gap-1 overflow-hidden text-[11.5px] whitespace-nowrap text-faint">
            {!group && chat.members[0] && (
              <>
                {chat.members[0].blocked ? (
                  <span>Blocked</span>
                ) : chat.members[0].friend ? (
                  <PresenceLabel presence={chat.members[0].presence} status={chat.members[0].status} className="max-w-[260px] truncate" />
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
                <span className="truncate">
                  {chat.ready ? "End-to-end encrypted" : "Setting up encryption"}
                  {group && ` · ${chat.members.length + 1} people`}
                </span>
              </>
            )}
            <AnimatePresence mode="wait" initial={false}>
              {route && !narrow && (
                <motion.span key={route} {...fade} className="flex shrink-0 items-center gap-1">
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
          size="icon-sm"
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
            size="icon-sm"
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
              size="icon-sm"
              aria-label="Search messages"
              aria-pressed={searching}
              data-tooltip="Search messages (Ctrl+F)"
              data-tooltip-side="bottom"
              onClick={() => setSearching((s) => !s)}
            >
              <Search />
            </Button>
            <PinsButton chatId={chat.id} />
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={inspectorOpen ? "Hide details" : "Show details"}
              aria-expanded={inspectorOpen}
              data-tooltip={inspectorOpen ? "Hide details" : "Show details"}
              data-tooltip-side="bottom"
              onClick={toggleInspector}
            >
              {inspectorOpen ? <PanelRightClose /> : <PanelRight />}
            </Button>
          </>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="More"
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
              { ...e, preventDefault: () => {}, clientX: r.right - 192, clientY: r.bottom + 4 },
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
      {!group && chat.members[0] && <KeyChangedBar contact={chat.members[0]} />}

      <div ref={scroller} onScroll={onScroll} className="relative flex-1 overflow-y-auto pt-3 pb-6">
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

      <div className="relative">
        <AnimatePresence>
          {(newBelow > 0 || readingBack) && (
            <motion.button
              key="latest"
              type="button"
              {...popUp}
              style={{ transformOrigin: "bottom center" }}
              onClick={toLatest}
              title={`Jump to latest (${isMacDesktop ? "⌘J" : "Ctrl+J"})`}
              className="absolute -top-11 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-full max-w-[calc(100%-1.5rem)] border border-line bg-surface px-3 py-1.5 text-[12.5px] font-medium shadow-pane hover:border-line-strong"
            >
              <ArrowDown className="size-3.5 shrink-0" />
              <span className="truncate">
                {newBelow === 0 ? "You're viewing older messages" : newBelow === 1 ? "New message" : "New messages"} · Jump to latest
              </span>
            </motion.button>
          )}
        </AnimatePresence>
      </div>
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
          onPasteFiles={pasted}
          onEditLast={editLast}
          onEscape={() => setReplyTo(null)}
          onTyping={(t) => void api.setTyping(chat.id, t).catch(() => {})}
          tools={(insert) => (
            <>
              {gifs.shown && !chat.request && <GifButton onPick={sendGif} ready={gifs.ready} status={gifs.status} />}
              <EmojiButton onPick={insert} className="size-9" />
            </>
          )}
          leading={
            <button
              type="button"
              aria-label="Attach files"
              data-tooltip="Attach files"
              // A click leaves the cursor in the message box, so Enter after
              // choosing files sends them instead of opening this again.
              onMouseDown={(e) => e.preventDefault()}
              onClick={async () => {
                const paths = await api.pickFiles();
                if (paths.length) addFiles(await fromPaths(paths));
              }}
              className="flex size-9 items-center justify-center rounded-lg text-faint hover:bg-hover hover:text-fg"
            >
              <Paperclip className="size-4" />
            </button>
          }
          above={
            <AnimatePresence initial={false}>
            {(replyTo || files.length > 0) && (
              <motion.div key="above" {...collapse} className="overflow-hidden border-b border-line">
                {replyTo && (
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
                )}
                {files.length > 0 && (
                  <div className="flex items-center gap-2 overflow-x-auto px-3 py-2">
                    {files.map((f, i) => (
                      <div key={f.key} className="group relative flex h-16 w-44 shrink-0 items-center gap-2 rounded-xl border border-line bg-surface-2 p-2">
                        {f.preview ? (
                          <img src={f.preview} alt="" className="size-12 rounded-lg object-cover" />
                        ) : f.kind === "video" ? (
                          <Film className="size-8 shrink-0 text-faint" />
                        ) : (
                          <FileText className="size-8 shrink-0 text-faint" />
                        )}
                        <div className="min-w-0 text-[12px]">
                          <div className="truncate text-fg" data-tooltip={f.label}>
                            {f.label}
                          </div>
                          <div className="text-faint">{formatSize(f.size)}</div>
                        </div>
                        <button
                          type="button"
                          aria-label={`Remove ${f.label}`}
                          data-tooltip="Remove"
                          onClick={() => setFiles((all) => all.filter((_, j) => j !== i))}
                          className="absolute -top-1.5 -right-1.5 hidden rounded-full border border-line bg-surface p-0.5 text-faint group-hover:block hover:text-danger"
                        >
                          <X className="size-3" />
                        </button>
                      </div>
                    ))}
                    {files.some((f) => f.kind === "image") && (
                      <label
                        className="ml-1 flex shrink-0 items-center gap-1.5 text-[12px] text-muted"
                        data-tooltip={original ? "Photos are sent as they are, including location and camera details." : `Photos are resized to ${settings?.photoMaxPx ?? 2560} px, and location and camera details are removed.`}
                      >
                        <input type="checkbox" checked={original} onChange={(e) => setOriginal(e.target.checked)} className="accent-[var(--color-volt)]" />
                        Original quality
                      </label>
                    )}
                  </div>
                )}
              </motion.div>
            )}
            </AnimatePresence>
          }
          footer={
            preparing ? (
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
      <ChatAvatar chat={chat} size="lg" />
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
                  <span className="flex-1 truncate text-[13.5px]">
                    {m.name}
                    {m.blocked && <span className="ml-1.5 text-[11.5px] text-faint">Blocked</span>}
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
  onAdd,
  onDecline,
  onBlock,
}: {
  name: string;
  request: boolean;
  onAdd: () => void;
  onDecline: () => void;
  onBlock: () => void;
}) {
  return (
    <motion.div {...collapse} className="mx-4 mb-2 flex items-center gap-3 rounded-xl border border-line bg-surface px-4 py-2.5 text-[13px]">
      <UserPlus className="size-4 shrink-0 text-faint" />
      <span className="flex-1 text-muted">
        {request ? (
          <>
            <span className="font-medium text-fg">{name}</span> wants to be friends. They won't see your status or that you've read this until you approve.
          </>
        ) : (
          <>
            <span className="font-medium text-fg">{name}</span> isn't in your friends. Add them to see their status and let them see yours.
          </>
        )}
      </span>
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
    </motion.div>
  );
}

/** The pin in the chat's header: opens the details at Pinned, with the count. */
function PinsButton({ chatId }: { chatId: string }) {
  const count = usePinned(chatId).data?.length ?? 0;
  const showPins = useUi((s) => s.showPins);
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={count ? `Pinned messages, ${count}` : "Pinned messages"}
      data-tooltip="Pinned messages"
      data-tooltip-side="bottom"
      onClick={showPins}
      className="relative"
    >
      <Pin />
      <AnimatePresence>
        {count > 0 && (
          <motion.span
            key="count"
            {...pop}
            className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-volt px-1 text-[10px] font-semibold text-on-volt"
          >
            {count}
          </motion.span>
        )}
      </AnimatePresence>
    </Button>
  );
}

/** Pinned messages, searchable; click one to see it in the chat. */
function PinnedSection({ chatId }: { chatId: string }) {
  const all = usePinned(chatId).data ?? [];
  const [query, setQuery] = useState("");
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
  const q = query.trim().toLowerCase();
  const pinned = q
    ? all.filter(({ message: m }) => `${m.body} ${m.attachments.map((a) => a.name).join(" ")}`.toLowerCase().includes(q))
    : all;
  const chat = useChats().data?.find((c) => c.id === chatId);
  const profile = useProfile();
  const pin = usePinMessage(chatId);
  const canPin = chat?.rights.editGroup ?? false;
  const person = (id: string): Person =>
    id === profile?.identityId ? profile : (chat?.members.find((m) => m.identityId === id) ?? { name: "Someone", color: "#8a8f98", avatar: null });
  return (
    <section ref={section} className="scroll-mt-2 border-b border-line px-5 py-4">
      <h4 className="flex items-center gap-1.5 text-[13px] font-medium [&_svg]:size-4 [&_svg]:text-faint">
        <Pin /> Pinned
        {all.length > 0 && <span className="text-[12px] font-normal text-faint">{all.length}</span>}
      </h4>
      {all.length > 2 && (
        <label className="mt-2 flex h-8 items-center gap-2 rounded-lg border border-line bg-surface px-2.5 focus-within:border-line-strong">
          <Search className="size-3.5 shrink-0 text-faint" />
          <input
            ref={search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            placeholder="Search pinned"
            aria-label="Search pinned messages"
            className="min-w-0 flex-1 bg-transparent text-[12.5px] text-fg outline-none placeholder:text-faint"
          />
        </label>
      )}
      {q && pinned.length === 0 ? (
        <p className="mt-1.5 text-[12.5px] text-faint">No pinned messages match that.</p>
      ) : all.length === 0 ? (
        <p className="mt-1.5 text-[12.5px] text-faint">
          {canPin ? "Pin a message from its menu to keep it here." : "Nothing pinned yet"}
        </p>
      ) : (
        <ul className="mt-2 flex flex-col gap-1.5">
          <AnimatePresence initial={false}>
            {pinned.map(({ message: m, pinnedBy, pinnedAt }) => {
              const author = person(m.authorId);
              const text = m.body.trim() || m.attachments[0]?.name || "A message";
              return (
                <motion.li key={m.id} layout {...collapse} className="group/pin relative">
                  <button
                    type="button"
                    onClick={() => jumpTo(m.id)}
                    data-tooltip={`Pinned by ${pinnedBy === profile?.identityId ? "you" : person(pinnedBy).name}, ${longDate(pinnedAt)}`}
                    className="flex w-full gap-2.5 rounded-lg border border-line bg-surface px-2.5 py-2 text-left hover:border-line-strong"
                  >
                    <Avatar name={author.name} color={author.color} src={author.avatar} size="xs" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-1.5 pr-5">
                        <span className="truncate text-[12.5px] font-medium text-fg">{author.name}</span>
                        <span className="shrink-0 text-[11px] text-faint">{dayLabel(m.sentAt)}</span>
                      </span>
                      <span className="line-clamp-2 text-[12.5px] break-words text-muted">{text}</span>
                    </span>
                  </button>
                  {canPin && (
                    <button
                      type="button"
                      aria-label="Unpin"
                      data-tooltip="Unpin"
                      onClick={() => pin.mutate({ id: m.id, on: false })}
                      className="absolute top-1.5 right-1.5 hidden size-6 items-center justify-center rounded-md text-faint group-hover/pin:flex hover:bg-hover hover:text-fg"
                    >
                      <PinOff className="size-3.5" />
                    </button>
                  )}
                </motion.li>
              );
            })}
          </AnimatePresence>
        </ul>
      )}
    </section>
  );
}

/** A group invite from someone who isn't your friend, before you answer it. */
function InvitePane({ chat }: { chat: ChatSummary }) {
  const actions = usePeopleActions();
  const inviter = chat.members.find((m) => m.identityId === chat.invitedBy);
  const others = chat.members.filter((m) => m.identityId !== chat.invitedBy);
  return (
    <Pane className="min-w-0 flex-1 items-center justify-center p-6">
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
