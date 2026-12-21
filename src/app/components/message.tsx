import { CommunityOwnerBadge } from "./community-owner";
import { useMenuPosition } from "@selfchat/ui";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { openLink } from "./link-check";
import { Ban, Copy, CornerUpLeft, ExternalLink, Eye, EyeOff, FileLock2, Flag, Forward, Info, Link2, MoreHorizontal, Pencil, Pin, PinOff, RotateCw, SmilePlus, Trash2 } from "@selfchat/ui/icons";
import { useQueryClient } from "@tanstack/react-query";
import { useResend } from "../core/queries";
import { communityOfMessage, deleteWaitingMessage, resendCommunityMessage } from "../core/community-queries";
import { findChannel } from "../core/communities";
import { AnimatePresence, motion } from "motion/react";
import { Avatar, EmojiText, StatusIcon, arrive, cn, collapse, ease, isEmojiOnly, popDown, reactionPop, spring } from "@selfchat/ui";
import { api, errorMessage, type Message } from "../core/api";
import { clockTime, longDate } from "../lib/format";
import { formatSize } from "../lib/images";
import { useProfileTrigger } from "./profile-card";
import { EmojiButton } from "./emoji-button";
import { useCommunityEmoji } from "./community-emoji-context";
import { withCommunityEmoji } from "../lib/community-emoji";
import { STARTER_EMOJI, countEmoji, emojiInfo, emojiNow, loadEmoji, shortName } from "../lib/emoji";
import { Attachments } from "./attachments";
import { EmbedCard } from "./embed";
import { MessageLinkChip } from "./message-link";
import { fileItems } from "./message-files";
import { linkOnly } from "../lib/link-only";
import { inviteLinksIn, inviteOnly } from "../lib/community-links";
import { MESSAGE_LINK, parseMessageLink } from "../lib/message-links";
import { linkTo, useOpenMessageLink } from "../core/message-links";
import { InviteCard } from "./invite-card";
import { RichText } from "./rich-text";
import { plainText } from "../lib/markdown";
import { useContextMenu, usePeopleActions, type MenuItem } from "./people";
import type { Contact } from "../core/api";
import { MINE_CLASS, isPicked, nameStyle, tintVars } from "../lib/readable-colors";

export interface Person {
  communityOwner?: boolean;
  name: string;
  color: string;
  /** Their name colour, if they picked one. */
  nameColor?: string | null;
  avatar?: string | null;
  /** You ignored them: their messages fold away. */
  ignored?: boolean;
}

const STATUS_TEXT = { waiting: "Waiting", stored: "Sent", delivered: "Delivered", read: "Read", failed: "Not sent" } as const;

/** Who a waiting message is waiting for: the friend's name, or "the others" in a group. */
function waitingText(people: Map<string, Person>, me: string, inChannel: boolean): string {
  if (inChannel) return "Waiting for the community's server";
  const others = [...people.entries()].filter(([id]) => id !== me);
  return others.length === 1 ? `Waiting for ${others[0][1].name} to come online` : "Waiting for the others to come online";
}

/** Quick reactions in the hover bar: your most recent, then these. */
const DEFAULT_QUICK = ["😂", "👍", "❤️"];
const RECENT_KEY = "selfchat.recentReactions";

function recentReactions(count = 3): string[] {
  try {
    const r = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]") as string[];
    return [...new Set([...r, ...DEFAULT_QUICK, ...STARTER_EMOJI])].slice(0, count);
  } catch {
    return [...DEFAULT_QUICK, ...STARTER_EMOJI].slice(0, count);
  }
}

function rememberReaction(emoji: string) {
  countEmoji(emoji);
  try {
    const r = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]") as string[];
    localStorage.setItem(RECENT_KEY, JSON.stringify([emoji, ...r.filter((e) => e !== emoji)].slice(0, 8)));
  } catch {
    // Not remembered; the defaults still work.
  }
}

function Mention({ identity, text }: { identity?: string; text: string }) {
  const trigger = useProfileTrigger(identity);
  return (
    <span {...trigger} className={cn("rounded-md bg-volt-soft px-1 font-medium text-volt-text", identity && "cursor-pointer hover:underline")}>
      {text}
    </span>
  );
}

/**
 * Links, message links, @mentions and emoji in a message's text. `plain` (a request's
 * message) shows links as text you can't click.
 */
export function MessageText({ text, mentions, plain }: { text: string; mentions: Map<string, string | undefined>; plain?: boolean }) {
  const names = [...mentions.keys()].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(
    `(https?://[^\\s<>]+[^\\s<>.,;:!?'")\\]]|${MESSAGE_LINK})${names.length ? `|(@(?:${names.join("|")}))` : ""}`,
    "gu",
  );
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    const i = m.index ?? 0;
    if (i > last) out.push(<WithEmoji key={`t${last}`} text={text.slice(last, i)} />);
    if (m[1] && plain) {
      out.push(<span key={`l${i}`}>{m[1]}</span>);
    } else if (m[1] && parseMessageLink(m[1])) {
      out.push(<MessageLinkChip key={`l${i}`} link={m[1]} />);
    } else if (m[1]) {
      const url = m[1];
      out.push(
        <a
          key={`l${i}`}
          href={url}
          onClick={(e) => {
            e.preventDefault();
            openLink(url);
          }}
          data-tooltip={url.length > 80 ? `${url.slice(0, 80)}…` : url}
          className="text-volt-text underline-offset-2 hover:underline"
        >
          {url}
        </a>,
      );
    } else {
      out.push(
        <Mention key={`m${i}`} text={m[0]} identity={plain ? undefined : mentions.get(m[0].slice(1))} />,
      );
    }
    last = i + m[0].length;
  }
  if (last < text.length) out.push(<WithEmoji key={`t${last}`} text={text.slice(last)} />);
  return <>{out}</>;
}

/** Text with its emoji drawn, including the open community's own (`:name:`). */
function WithEmoji({ text }: { text: string }) {
  const custom = useCommunityEmoji();
  if (!custom) return <EmojiText text={text} />;
  return (
    <>
      {withCommunityEmoji(text, custom.items).map((p, i) =>
        typeof p === "string" ? (
          <EmojiText key={i} text={p} />
        ) : (
          <CustomEmoji key={i} name={p.name} picture={p.picture} className="mx-px inline-block size-[1.375em] align-[-0.3em]" />
        ),
      )}
    </>
  );
}

/** One of a community's own emoji: its picture, named for screen readers and on hover. */
function CustomEmoji({ name, picture, className }: { name: string; picture: string; className?: string }) {
  return <img src={picture} alt={`:${name}:`} data-tooltip={`:${name}:`} draggable={false} className={cn("object-contain", className)} />;
}

/** Who's @-mentioned in some text, from the people in the chat. */
export function mentionsIn(text: string, people: Map<string, Person>): string[] {
  return [...people.entries()].filter(([, p]) => text.includes(`@${p.name}`)).map(([id]) => id);
}

type ChatMessageProps = Parameters<typeof ChatMessageRow>[0];

/**
 * One message row, drawn again only when what it shows changes. The list
 * is refetched on every change in the chat, and unchanged messages keep
 * the same object (TanStack Query's structural sharing), so most rows are
 * skipped. The callbacks only set state or call the core, so a newer copy
 * of one doesn't change what the row does.
 */
export const ChatMessage = memo(ChatMessageRow, (a: ChatMessageProps, b: ChatMessageProps) =>
  a.m === b.m &&
  a.author === b.author &&
  a.me === b.me &&
  a.people === b.people &&
  a.continued === b.continued &&
  a.editing === b.editing &&
  !!a.onPin === !!b.onPin &&
  !!a.onInfo === !!b.onInfo &&
  !!a.onReport === !!b.onReport &&
  a.fresh === b.fresh &&
  a.moderator === b.moderator &&
  a.quiet === b.quiet &&
  a.mineColor === b.mineColor,
);

/** A touch screen: messages swipe to the right to reply. */
const TOUCH = typeof window !== "undefined" && matchMedia("(pointer: coarse)").matches;
/** How far a message is swiped before letting go replies to it. */
const SWIPE_TO_REPLY_PX = 56;

function ChatMessageRow({
  m,
  author,
  me,
  people,
  continued,
  editing,
  onEdit,
  onReply,
  onForward,
  onInfo,
  onJump,
  onPin,
  onReport,
  fresh,
  moderator,
  quiet,
  mineColor,
}: {
  m: Message;
  author: Person;
  me: string;
  people: Map<string, Person>;
  continued: boolean;
  editing: boolean;
  onEdit: (on: boolean) => void;
  onReply: () => void;
  onForward: () => void;
  /** Opens Message info; only for your own messages, where it's shown. */
  onInfo?: () => void;
  onJump: (id: string) => void;
  /** Pins or unpins; missing when you may not pin here. */
  onPin?: (on: boolean) => void;
  /** Reports the message to a community's moderators; missing where there's no one to report to. */
  onReport?: () => void;
  /** Arrived while the chat was open: slides in. */
  fresh?: boolean;
  /** You may delete someone else's message for everyone here (a group owner, or someone they allow). */
  moderator?: boolean;
  /** From someone you haven't accepted: no links, previews or files until you do. */
  quiet?: boolean;
  /** My messages colour, which tints your own messages. */
  mineColor?: string | null;
}) {
  const [menu, setMenu] = useState(false);
  const [hover, setHover] = useState(false);
  const [picker, setPicker] = useState(false);
  // Emoji names for the right-click menu's reactions, loaded once by the first message you point at.
  useEffect(() => {
    if (hover) void loadEmoji().catch(() => {});
  }, [hover]);
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined);
  const local = m.id.startsWith("local-");
  const failed = m.mine && m.status === "failed";
  const resend = useResend(m.chatId);
  const qc = useQueryClient();
  const mentionsMe = !m.mine && m.mentions.includes(me);
  const profile = useProfileTrigger(m.authorId);
  const actions = usePeopleActions();
  const rightClick = useContextMenu();
  const openMessageLink = useOpenMessageLink();
  // Ignore and Block from a message: the actions only need who it is.
  const them = { identityId: m.authorId, name: author.name } as Contact;
  const [shown, setShown] = useState(false);
  // Reactions already there when the message showed stay still; new ones pop in.
  const before = useRef(new Map(m.reactions.map((r) => [r.emoji, r.count])));
  // One that's taken away and comes back pops in again.
  for (const e of [...before.current.keys()]) if (!m.reactions.some((r) => r.emoji === e)) before.current.delete(e);
  if (!m.mine && author.ignored && !shown) {
    return (
      <div className="flex items-center gap-2 px-4 py-1 pl-[60px] text-[12.5px] text-faint">
        <EyeOff className="size-3.5 shrink-0" />
        <span>A message from {author.name}, who you ignored.</span>
        <button type="button" onClick={() => setShown(true)} className="rounded-md px-1 text-muted hover:bg-hover hover:text-fg">
          Show
        </button>
      </div>
    );
  }
  const mentions = new Map<string, string | undefined>();
  for (const id of m.mentions) {
    const name = people.get(id)?.name;
    // Messages store names in the text, so two people with the same name are ambiguous.
    if (name) mentions.set(name, mentions.has(name) && mentions.get(name) !== id ? undefined : id);
  }
  const react = (emoji: string, on: boolean) => {
    // A community's own emoji stays out of the quick reactions, which every chat shows.
    if (on && !emoji.startsWith(":")) rememberReaction(emoji);
    const community = communityOfMessage(m);
    if (community) void api.reactCommunityMessage(community, m.id, emoji, on).catch((e) => alert(errorMessage(e)));
    else void api.react(m.id, emoji, on);
  };
  const toggle = (emoji: string) => react(emoji, !m.reactions.find((r) => r.emoji === emoji)?.mine);
  const remove = (forEveryone: boolean) => {
    const ask = forEveryone
      ? "Delete this message for everyone? They'll see that a message was deleted."
      : "Delete this message from your devices? The others keep their copy.";
    const community = communityOfMessage(m);
    // A channel message is on its community server: deleting it there deletes it for everyone.
    if (community) {
      if (confirm("Delete this message for everyone in the channel?")) void api.deleteCommunityMessage(community, m.id).catch((e) => alert(errorMessage(e)));
      return;
    }
    if (confirm(ask)) void api.deleteMessage(m.id, forEveryone).catch((e) => alert(errorMessage(e)));
  };
  // A channel message lives on its community server: deleting it there is for everyone.
  const inCommunity = !!communityOfMessage(m);
  /** What you can do with this message: the More menu, and right-click. */
  const messageItems = (): MenuItem[] => {
    if (local) {
      const community = communityOfMessage(m);
      return [
        ...(m.body ? [{ label: "Copy text", icon: <Copy />, run: () => void navigator.clipboard.writeText(m.body) }] : []),
        ...(community ? [{ label: "Delete", icon: <Trash2 />, run: () => void deleteWaitingMessage(qc, community, m), danger: true }] : []),
      ];
    }
    if (m.deleted) return inCommunity ? [] : [{ label: "Delete for me", icon: <Trash2 />, run: () => remove(false), danger: true }];
    const items: (MenuItem | false | "" | undefined | null)[] = [
      m.mine && m.body !== undefined && { label: "Edit", icon: <Pencil />, run: () => onEdit(true) },
      { label: "Reply", icon: <CornerUpLeft />, run: onReply },
      { label: "Forward", icon: <Forward />, run: onForward },
      onInfo && { label: "Message info", icon: <Info />, run: onInfo },
      onPin &&
        (m.pinned
          ? { label: "Unpin", icon: <PinOff />, run: () => onPin(false) }
          : { label: "Pin", icon: <Pin />, run: () => onPin(true) }),
      m.body && { label: "Copy text", icon: <Copy />, run: () => void navigator.clipboard.writeText(m.body) },
      { label: "Copy message link", icon: <Link2 />, run: () => void navigator.clipboard.writeText(linkTo(m)) },
      !inCommunity && { label: "Delete for me", icon: <Trash2 />, run: () => remove(false), danger: true },
      !m.mine && onReport && { label: "Report message", icon: <Flag />, run: onReport },
      (m.mine || moderator) && { label: "Delete for everyone", icon: <Trash2 />, run: () => remove(true), danger: true },
      !m.mine &&
        (author.ignored
          ? { label: `Stop ignoring ${author.name}`, icon: <Eye />, run: () => void actions.ignore(them, false) }
          : { label: `Ignore ${author.name}`, icon: <EyeOff />, run: () => void actions.ignore(them, true) }),
      !m.mine && { label: `Block ${author.name}`, icon: <Ban />, run: () => void actions.block(them), danger: true },
    ];
    return items.filter((it): it is MenuItem => !!it);
  };
  /** Right-click: the message's actions, after copying what you selected or the link you clicked, and before what the file you clicked can do. */
  const openMenu = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    // From an open menu (it renders elsewhere in the page): not this message's.
    if (!e.currentTarget.contains(target)) return;
    // Editing, or a field: its own menu (cut, copy, paste).
    if (editing || target.closest("input, textarea")) return;
    const first: MenuItem[] = [];
    const selected = window.getSelection()?.toString().trim();
    if (selected && window.getSelection()?.containsNode(e.currentTarget, true))
      first.push({ label: "Copy", icon: <Copy />, run: () => void navigator.clipboard.writeText(selected) });
    const link = target.closest<HTMLAnchorElement>("a[href]")?.href;
    if (link)
      first.push(
        { label: "Open link", icon: <ExternalLink />, run: () => (parseMessageLink(link) ? openMessageLink(link) : openLink(link)) },
        { label: "Copy link", icon: <Link2 />, run: () => void navigator.clipboard.writeText(link) },
      );
    const canReact = !local && !m.deleted && !target.closest("[data-profile-trigger]");
    const list = emojiNow();
    const named = (emoji: string) => {
      const info = list && emojiInfo(list, emoji);
      return info ? shortName(info) : emoji;
    };
    // Your most used reactions across the top, one click each.
    const quick = canReact ? recentReactions(4).map((emoji) => ({ emoji, label: `React ${named(emoji)}`, run: () => react(emoji, true) })) : undefined;
    rightClick.open(e, [...first, ...messageItems(), ...(local || m.deleted ? [] : fileItems(m, target))], quick);
  };
  const replyPerson = m.replyTo?.authorId ? people.get(m.replyTo.authorId) : undefined;
  const replyAuthor = m.replyTo?.authorId ? (replyPerson?.name ?? "Someone") : null;
  // Your message's ticks, on every one of your messages, always: next to
  // the time on a message that shows it, and right after the text on the
  // ones under it (or under their files when there's no text). In a
  // channel there's no one device to deliver to, so only the clock while
  // it's on its way to the community server.
  const headed = !continued || !!m.replyTo;
  const ticks =
    m.mine && m.status !== "failed" && !m.deleted && (!findChannel(m.chatId) || m.status === "waiting") ? (
      <span
        data-tooltip={m.status === "waiting" ? waitingText(people, me, !!findChannel(m.chatId)) : STATUS_TEXT[m.status]}
        className="inline-flex text-faint"
      >
        <StatusIcon status={m.status} />
      </span>
    ) : null;
  // A community invite shows as a card; a message that's only the invite shows the card alone.
  const invites = m.deleted || quiet || editing ? [] : inviteLinksIn(m.body).slice(0, 3);
  const cardOnly = invites.length > 0 && inviteOnly(m.body);
  const textShown = !m.deleted && !editing && !!m.body && !cardOnly && !(m.embed && !quiet && linkOnly(m.body, m.embed.url));

  const tinted = m.mine && isPicked(mineColor);
  // Right-click, or press and hold on a touch screen, opens the menu. Not
  // on links, files or selected text, which keep the system's own menu.
  const menuHere = !local && !editing && !m.deleted;
  const ownMenu = (target: EventTarget | null) =>
    menuHere && !(target as Element | null)?.closest?.("a, video, audio, input, textarea") && !window.getSelection()?.toString();
  const stopHold = () => {
    if (hold.current) clearTimeout(hold.current);
    hold.current = undefined;
  };

  return (
    <motion.div
      {...(fresh ? arrive : {})}
      id={`msg-${m.id}`}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onContextMenu={openMenu}
      onPointerDown={(e) => {
        if (e.pointerType !== "touch" || !ownMenu(e.target)) return;
        stopHold();
        hold.current = setTimeout(() => setMenu(true), 500);
      }}
      onPointerUp={stopHold}
      onPointerCancel={stopHold}
      onPointerMove={stopHold}
      // On a touch screen, swipe a message to the right to reply to it.
      drag={TOUCH && !editing ? "x" : false}
      dragDirectionLock
      dragConstraints={{ left: 0, right: 0 }}
      dragElastic={{ left: 0, right: 0.4 }}
      dragSnapToOrigin
      onDragEnd={(_, info) => {
        if (info.offset.x > SWIPE_TO_REPLY_PX) onReply();
      }}
      style={{ ...(tinted ? tintVars(mineColor) : {}), touchAction: TOUCH ? "pan-y" : undefined }}
      className={cn(
        "group relative flex gap-3 px-4 transition-colors",
        continued && !m.replyTo ? "py-0.5" : "mt-2 pt-1.5 pb-0.5",
        mentionsMe ? "border-l-2 border-warning bg-warning/8 pl-[14px]" : tinted ? MINE_CLASS : "hover:bg-hover/60",
        !tinted && (menu || picker) && "bg-hover/60",
      )}
    >
      {m.replyTo && (
        <>
          {/* The line from this message's avatar up to the one it answers. */}
          <span aria-hidden className="pointer-events-none absolute top-[10px] left-[33px] h-[13px] w-[15px] rounded-tl-[8px] border-t-2 border-l-2 border-line-strong" />
          <button
            type="button"
            onClick={() => onJump(m.replyTo!.id)}
            data-tooltip="Go to the message"
            className="group/reply absolute top-0.5 left-[52px] flex max-w-[75%] items-center gap-1.5 text-[13px] leading-[18px] text-muted"
          >
            {replyAuthor ? (
              <>
                <Avatar
                  name={replyAuthor}
                  color={replyPerson?.color ?? "#8a8f98"}
                  src={replyPerson?.avatar}
                  size="2xs"
                />
                <span className="shrink-0 font-medium text-muted hover:underline">
                  {replyAuthor}
                </span>
                <span className="truncate text-fg/80 group-hover/reply:text-fg">{plainText(m.replyTo.snippet)}</span>
              </>
            ) : (
              <span className="italic text-faint">Original message isn't on this device</span>
            )}
          </button>
        </>
      )}
      <div className={cn("w-9 shrink-0", m.replyTo && "pt-4")}>
        {!continued || m.replyTo ? (
          <span {...profile} aria-label={`${author.name}'s profile`} className="block rounded-[12px] transition-[filter] hover:brightness-110">
            <Avatar name={author.name} color={author.color} src={author.avatar} />
          </span>
        ) : null}
      </div>
      <div className={cn("min-w-0 flex-1", m.replyTo && "pt-4")}>
        {(!continued || m.replyTo) && (
          <div className="flex items-baseline gap-2">
            <span
              {...profile}
              style={nameStyle(author.nameColor).style}
              className={cn("cursor-pointer font-medium hover:underline", nameStyle(author.nameColor).className)}
            >
              {author.name}
            </span>
            {author.communityOwner && <CommunityOwnerBadge />}
            <span className="text-[11.5px] text-faint" data-tooltip={longDate(m.sentAt)}>
              {clockTime(m.sentAt)}
            </span>
            {ticks && <span className="flex self-center">{ticks}</span>}
            {m.pinned && (
              <span className="flex items-center gap-0.5 self-center text-[11px] text-faint" data-tooltip="Pinned in this chat">
                <Pin className="size-3" /> Pinned
              </span>
            )}
          </div>
        )}
        {m.forwarded && (
          <div className="mt-0.5 flex items-center gap-1 text-[12px] text-faint italic">
            <Forward className="size-3" /> Forwarded
          </div>
        )}
        {m.deleted ? (
          <p className="flex items-center gap-1.5 text-[13.5px] text-faint italic">
            <Ban className="size-3.5" /> This message was deleted
          </p>
        ) : editing ? (
          <EditBox m={m} people={people} onDone={() => onEdit(false)} />
        ) : (
          // A message that's only a link shows its preview instead.
          m.body &&
          !cardOnly &&
          !(m.embed && !quiet && linkOnly(m.body, m.embed.url)) && (
            <div
              data-selectable
              className={cn(
                "message-text whitespace-pre-wrap break-words",
                failed ? "text-danger" : "text-fg/90",
                isEmojiOnly(m.body) && "emoji-only py-0.5",
              )}
            >
              <RichText
                text={m.body}
                renderText={(text, key) => <MessageText key={key} text={text} mentions={mentions} plain={quiet} />}
              />
              {m.editedAt && (
                <span className="ml-1.5 text-[11px] text-faint" data-tooltip={`Edited ${longDate(m.editedAt)}`}>
                  (edited)
                </span>
              )}
              {!headed && ticks && <span className="ml-1.5 inline-flex align-[-2px]">{ticks}</span>}
            </div>
          )
        )}
        {m.attachments.length > 0 && (quiet ? <HeldFiles m={m} /> : <Attachments m={m} />)}
        {m.embed && !quiet && <EmbedCard embed={m.embed} />}
        {invites.map((link) => (
          <InviteCard key={link} link={link} />
        ))}
        {!headed && !textShown && ticks && <div className="flex pt-0.5">{ticks}</div>}
        <AnimatePresence initial={false}>
          {m.reactions.length > 0 && (
            // The row opens when the first reaction lands.
            <motion.div key="reactions" {...collapse} className="overflow-hidden">
              <div className="flex flex-wrap items-center gap-1 pt-1">
                <AnimatePresence mode="popLayout">
                  {m.reactions.map((r) => (
                    <ReactionChip
                      key={r.emoji}
                      emoji={r.emoji}
                      count={r.count}
                      mine={r.mine}
                      before={before.current.get(r.emoji)}
                      names={r.people.map((p) => (p === me ? "You" : (people.get(p)?.name ?? "Someone")))}
                      onClick={() => toggle(r.emoji)}
                    />
                  ))}
                </AnimatePresence>
                <EmojiButton
                  onPick={(e) => react(e, true)}
                  label="Add reaction"
                  icon={<SmilePlus className="size-3.5" />}
                  className="size-7 rounded-lg border border-line bg-surface"
                />
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        {failed && (
          <span className="mt-0.5 flex items-center gap-1.5 text-[12px] text-danger">
            <StatusIcon status="failed" /> Not sent
            <button
              type="button"
              onClick={() => (local && inCommunity ? void resendCommunityMessage(qc, m) : resend.mutate(m.id))}
              disabled={resend.isPending}
              data-tooltip="Send it again"
              className="ml-1 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium hover:bg-danger/10"
            >
              <RotateCw className={cn("size-3.5", resend.isPending && "animate-spin")} /> Resend
            </button>
          </span>
        )}
      </div>

      <AnimatePresence>
      {!local && !editing && m.deleted && (hover || menu) && (
        <motion.div
          key="bar"
          initial={{ opacity: 0, y: 4, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1, transition: ease }}
          exit={{ opacity: 0, y: 2, transition: { duration: 0.08 } }}
          className="absolute -top-4 right-4 z-10 flex items-center gap-0.5 rounded-xl border border-line bg-surface p-0.5 shadow-pane"
        >
          <ToolButton label="Delete for me" onClick={() => remove(false)}>
            <Trash2 className="size-4" />
          </ToolButton>
        </motion.div>
      )}
      {!local && !editing && !m.deleted && (hover || menu || picker) && (
        <motion.div
          key="bar"
          initial={{ opacity: 0, y: 4, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1, transition: ease }}
          exit={{ opacity: 0, y: 2, transition: { duration: 0.08 } }}
          className="absolute -top-4 right-4 z-10 flex items-center gap-0.5 rounded-xl border border-line bg-surface p-0.5 shadow-pane"
        >
          {recentReactions().map((e) => (
            <button
              key={e}
              type="button"
              aria-label={`React ${e}`}
              data-tooltip={`React ${e}`}
              onClick={() => react(e, true)}
              className="emoji flex size-8 items-center justify-center rounded-lg text-[18px] hover:bg-hover"
            >
              {e}
            </button>
          ))}
          <span className="mx-0.5 h-5 w-px bg-line" aria-hidden />
          <EmojiButton
            onPick={(e) => react(e, true)}
            label="Add reaction"
            icon={<SmilePlus className="size-4" />}
            below
            open={picker}
            onOpenChange={setPicker}
          />
          <ToolButton label="Reply" onClick={onReply}>
            <CornerUpLeft className="size-4" />
          </ToolButton>
          <ToolButton label="Forward" onClick={onForward}>
            <Forward className="size-4" />
          </ToolButton>
          <div className="relative">
            <ToolButton label="More" onClick={() => setMenu((o) => !o)}>
              <MoreHorizontal className="size-4" />
            </ToolButton>
            <AnimatePresence>
            {menu && (
              <MoreMenu
                onClose={() => setMenu(false)}
                items={messageItems()}
              />
            )}
            </AnimatePresence>
          </div>
        </motion.div>
      )}
      </AnimatePresence>
      {rightClick.menu}
    </motion.div>
  );
}

/**
 * One reaction under a message. A new one pops in with a bounce; when its
 * count changes, the emoji bumps and the number rolls. Ones that were
 * already there when the chat opened don't move.
 */
function ReactionChip({
  emoji,
  count,
  mine,
  before,
  names,
  onClick,
}: {
  emoji: string;
  count: number;
  mine: boolean;
  /** Its count when the message first showed; missing if it's new since. */
  before: number | undefined;
  names: string[];
  onClick: () => void;
}) {
  // A count that moved since the message showed (not a brand-new chip,
  // which pops in on its own).
  const changed = before !== undefined && before !== count;
  const custom = useCommunityEmoji();
  const picture = custom && /^:[a-z0-9_]{2,32}:$/.test(emoji) ? custom.items.find((e) => `:${e.name}:` === emoji)?.picture : undefined;
  return (
    <motion.button
      layout
      {...reactionPop}
      initial={before === undefined ? reactionPop.initial : false}
      whileTap={{ scale: 0.85 }}
      type="button"
      onClick={onClick}
      aria-pressed={mine}
      aria-label={`${emoji} ${count}: ${names.map((n) => (n === "You" ? "you" : n)).join(", ")}`}
      data-tooltip={names.join(", ")}
      className={cn(
        "flex h-7 items-center gap-1.5 rounded-lg border pr-2 pl-1.5 text-[12.5px] transition-colors",
        mine ? "border-volt/60 bg-volt-soft text-fg" : "border-line bg-surface text-muted hover:border-line-strong",
      )}
    >
      <motion.span
        key={`e${count}`}
        initial={changed ? { scale: 1.45, rotate: -12 } : false}
        animate={{ scale: 1, rotate: 0, transition: spring.bouncy }}
        className="emoji inline-flex size-[18px] items-center justify-center text-[15px]! leading-none"
      >
        {picture ? <CustomEmoji name={emoji.slice(1, -1)} picture={picture} className="size-[18px]" /> : emoji}
      </motion.span>
      <span className="relative inline-flex overflow-hidden">
        <motion.span
          key={`c${count}`}
          initial={changed ? { y: -10, opacity: 0 } : false}
          animate={{ y: 0, opacity: 1, transition: spring.snappy }}
          className="font-medium tabular-nums"
        >
          {count}
        </motion.span>
      </span>
    </motion.button>
  );
}

function ToolButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      data-tooltip={label}
      onClick={onClick}
      className="flex size-8 items-center justify-center rounded-lg text-faint hover:bg-hover hover:text-fg"
    >
      {children}
    </button>
  );
}

function MoreMenu({
  items,
  onClose,
}: {
  items: (false | "" | undefined | { label: string; icon: ReactNode; run: () => void; danger?: boolean })[];
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const placeMenu = useMenuPosition("below", undefined, box);
  useEffect(() => {
    const close = (e: PointerEvent) => !box.current?.parentElement?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", key);
    };
  }, [onClose]);
  return (
    <motion.div
      {...popDown}
      ref={placeMenu}
            role="menu"
      style={{ transformOrigin: "top right" }}
      className="absolute top-full right-0 z-30 mt-1 w-48 rounded-xl border border-line bg-surface p-1 shadow-pane"
    >
      {items.map(
        (it) =>
          it && (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              onClick={() => {
                onClose();
                it.run();
              }}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13.5px] hover:bg-hover [&_svg]:size-4",
                it.danger ? "text-danger [&_svg]:text-danger" : "[&_svg]:text-faint",
              )}
            >
              {it.icon} {it.label}
            </button>
          ),
      )}
    </motion.div>
  );
}

/** Editing one of your messages in place: Enter saves, Escape cancels. */
function EditBox({ m, people, onDone }: { m: Message; people: Map<string, Person>; onDone: () => void }) {
  const [text, setText] = useState(m.body);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.selectionStart = el.selectionEnd = el.value.length;
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);
  const save = async () => {
    if (text.trim() === m.body) return onDone();
    try {
      const community = communityOfMessage(m);
      if (community) await api.editCommunityMessage(community, m.id, text);
      else await api.editMessage(m.id, text, mentionsIn(text, people));
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <div className="mt-1">
      <textarea
        ref={ref}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onDone();
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void save();
          }
        }}
        className="w-full resize-none rounded-xl border border-line-strong bg-surface px-3 py-2 leading-relaxed text-fg outline-none"
      />
      <p className="mt-1 text-[12px] text-faint">
        {error ? <span className="text-danger">{error}</span> : <>Escape to cancel · Enter to save</>}
      </p>
    </div>
  );
}


/** A request's files: names only. Nothing downloads until you accept. */
function HeldFiles({ m }: { m: Message }) {
  return (
    <ul className="mt-1.5 flex flex-col gap-1">
      {m.attachments.map((a) => (
        <li key={a.id} className="flex w-fit max-w-full items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[12.5px] text-muted">
          <FileLock2 className="size-3.5 shrink-0 text-faint" />
          <span className="truncate">{a.name}</span>
          <span className="shrink-0 text-faint">{formatSize(a.size)}</span>
        </li>
      ))}
      <li className="text-[11.5px] text-faint">Files download once you accept.</li>
    </ul>
  );
}
