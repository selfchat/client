import { useRouter } from "@tanstack/react-router";
import { Plus as NewTabIcon } from "@selfchat/ui/icons";
import { chatPath } from "../../../core/chat-tabs";
import { useMenuPosition } from "@selfchat/ui";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { plainText } from "../../../lib/markdown";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Ban, Check, MessageCircle, MoreVertical, X, Search, ShieldCheck, UserMinus, UserPlus, Users } from "@selfchat/ui/icons";
import { AnimatePresence, motion } from "motion/react";
import { Avatar, Button, GroupAvatar, IconTile, LogoMark, Pane, PaneHeader, cn, collapse, popDown, spring } from "@selfchat/ui";
import { BackToChats } from "../direct";
import type { ChatSummary, Contact } from "../../../core/api";
import { useAppState, useChats, useContacts } from "../../../core/queries";
import { useUi } from "../../../core/ui-store";
import { PresenceLabel } from "../../../components/presence-label";
import { personItems, useContextMenu, usePeopleActions } from "../../../components/people";
import { MailboxOffersBanner } from "../../../components/mailbox-friends";
import { useProfileTrigger } from "../../../components/profile-card";
import { namesList } from "../../../components/friend-recovery";
import { FriendsPlaying } from "../../../components/playing-now";
import { WallpaperArea } from "../../../components/wallpaper";
import { HOME } from "../../../lib/wallpaper";

export const Route = createFileRoute("/_app/direct/")({
  component: Friends,
});


type Tab = "online" | "all";

/** Your friends: who's online, everyone, and adding someone new. */
function Friends() {
  const open = useUi((s) => s.open);
  const contacts = useContacts().data ?? [];
  const chats = useChats().data ?? [];
  const requests = chats.filter((c) => c.request);
  const invites = chats.filter((c) => c.invitedBy);
  const [tab, setTab] = useState<Tab>("online");
  const [query, setQuery] = useState("");
  const shown = contacts
    .filter((c) => tab === "all" || c.presence === "online" || c.presence === "away" || c.presence === "busy")
    .filter((c) => c.name.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <Pane main glow="color-mix(in oklab, var(--sc-volt) 60%, transparent)" className="min-w-0 flex-1">
      <PaneHeader className="gap-1.5">
        <BackToChats />
        <Users className="size-4 text-volt-text" />
        <h2 className="mr-2 font-medium">Friends</h2>
        <span className="mr-1 h-4 w-px bg-line" aria-hidden />
        <TabButton active={tab === "online"} onClick={() => setTab("online")}>
          Online
        </TabButton>
        <TabButton active={tab === "all"} onClick={() => setTab("all")}>
          All
        </TabButton>
        <Button variant="primary" size="sm" className="ml-auto" onClick={() => open("addFriend")}>
          <UserPlus /> Add friend
        </Button>
      </PaneHeader>

      <WallpaperArea place={HOME}>
      <div className="relative flex-1 overflow-y-auto px-5 py-4">
        <Requests requests={requests} invites={invites} />
        <MailboxOffersBanner />
        {contacts.length === 0 ? (
          requests.length + invites.length === 0 &&
          <Empty onAdd={() => open("addFriend")} />
        ) : (
          <>
            <label className="flex h-10 items-center gap-2 rounded-xl border border-line bg-surface px-3 focus-within:border-line-strong">
              <Search className="size-4 text-faint" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search"
                aria-label="Search friends"
                className="flex-1 bg-transparent text-fg outline-none placeholder:text-faint"
              />
            </label>
            {!query && <FriendsPlaying />}
            <h3 className="mt-5 mb-1 px-1 text-[12px] font-medium tracking-wide text-muted uppercase">
              {tab === "online" ? "Online" : "All friends"} — {shown.length}
            </h3>
            <ul className="-mx-1.5 flex flex-col gap-0.5">
              {shown.map((c) => (
                <FriendRow key={c.identityId} contact={c} />
              ))}
            </ul>
            {shown.length === 0 && (
              <div className="flex flex-col items-center gap-3 px-1 py-10 text-center text-muted">
                <IconTile>{query ? <Search /> : <Users />}</IconTile>
                <p>{query ? "No friends match that." : tab === "online" ? "No one's online right now." : "No friends yet."}</p>
              </div>
            )}
          </>
        )}
      </div>
      </WallpaperArea>
    </Pane>
  );
}

/**
 * Friend requests (people who wrote to you but aren't your friends yet) and
 * group invites (from people who aren't your friends). Quiet: no sound or
 * notification, and nothing from an invite shows until you join.
 */
function Requests({ requests, invites }: { requests: ChatSummary[]; invites: ChatSummary[] }) {
  const navigate = useNavigate();
  const previews = useAppState().data?.settings.privacy.requestPreviews ?? true;
  const actions = usePeopleActions();
  // Friends of friends: who of your friends know the person asking.
  const friends = useContacts().data ?? [];
  const known = (ids: string[]) => ids.map((id) => friends.find((f) => f.identityId === id)?.name).filter(Boolean) as string[];
  const count = requests.length + invites.length;
  const title = invites.length === 0 ? "Friend requests" : requests.length === 0 ? "Group invites" : "Requests";
  return (
    <AnimatePresence initial={false}>
      {count > 0 && (
        <motion.section key="requests" {...collapse} className="mb-5 overflow-hidden">
          <div className="mb-1 flex h-6 items-center justify-between px-1">
            <h3 className="text-[12px] font-medium tracking-wide text-muted uppercase">
              {title} — {count}
            </h3>
            {count > 1 && (
              <button
                type="button"
                onClick={() => void actions.declineAll(count)}
                className="rounded-md px-1.5 py-0.5 text-[12.5px] text-muted hover:bg-hover hover:text-danger"
              >
                Decline all
              </button>
            )}
          </div>
          <ul className="flex flex-col gap-1.5">
            <AnimatePresence initial={false}>
              {invites.map((chat) => {
                const inviter = chat.members.find((m) => m.identityId === chat.invitedBy);
                if (!inviter) return null;
                const others = chat.members.filter((m) => m.identityId !== inviter.identityId);
                return (
                  <motion.li key={chat.id} layout {...collapse} className={requestRow}>
                    <span className="flex min-w-0 flex-1 items-center gap-3">
                      <GroupAvatar people={[inviter, ...others]} />
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-fg">{chat.title}</span>
                        <span className="block truncate text-[12.5px] text-muted">
                          <span className="text-fg/80">{inviter.name}</span> added you to this group
                          {others.length > 0 && ` · with ${others.map((m) => m.name).join(", ")}`}
                        </span>
                      </span>
                    </span>
                    <RequestButtons
                      name={chat.title}
                      blockLabel={`Block ${inviter.name}`}
                      onBlock={() => void actions.blockInviter(chat.id, inviter)}
                      onDecline={() => void actions.declineInvite(chat.id)}
                      acceptLabel="Join"
                      onAccept={() => void actions.acceptInvite(chat.id)}
                    />
                  </motion.li>
                );
              })}
              {requests.map((chat) => {
                const c = chat.members[0];
                if (!c) return null;
                const open = () => navigate({ to: "/direct/$chatId", params: { chatId: chat.id } });
                return (
                  <motion.li key={chat.id} layout {...collapse} className={requestRow}>
                    <button type="button" onClick={open} className="flex min-w-0 flex-1 items-center gap-3 text-left" data-tooltip="Read their message">
                      <Avatar name={c.name} color={c.color} src={c.avatar} />
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-fg">{c.name}</span>
                        <span className="block truncate text-[12.5px] text-muted">
                          {(previews && chat.lastMessage?.body && plainText(chat.lastMessage.body)) || "Wants to be friends"}
                        </span>
                        {known(c.friendsInCommon).length > 0 && (
                          <span className="flex items-center gap-1 truncate text-[12px] text-faint">
                            <Users className="size-3 shrink-0" /> You both know {namesList(known(c.friendsInCommon))}
                          </span>
                        )}
                      </span>
                    </button>
                    <RequestButtons
                      name={c.name}
                      blockLabel={`Block ${c.name}`}
                      onBlock={() => void actions.block(c)}
                      onDecline={() => void actions.decline(c)}
                      acceptLabel="Approve"
                      onAccept={() => void actions.approve(c)}
                    />
                  </motion.li>
                );
              })}
            </AnimatePresence>
          </ul>
        </motion.section>
      )}
    </AnimatePresence>
  );
}

const requestRow = "flex items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5";

/** Block, Decline and Approve (or Join) for one request. */
function RequestButtons({
  name,
  blockLabel,
  onBlock,
  onDecline,
  acceptLabel,
  onAccept,
}: {
  name: string;
  blockLabel: string;
  onBlock: () => void;
  onDecline: () => void;
  acceptLabel: string;
  onAccept: () => void;
}) {
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      <Button variant="ghost" size="icon" aria-label={blockLabel} data-tooltip="Block" onClick={onBlock} className="rounded-full hover:text-danger">
        <Ban />
      </Button>
      <Button variant="ghost" size="icon" aria-label={`Decline ${name}`} data-tooltip="Decline" onClick={onDecline} className="rounded-full bg-surface-2 hover:text-danger">
        <X />
      </Button>
      <Button variant="primary" size="icon" aria-label={`${acceptLabel} ${name}`} data-tooltip={acceptLabel} onClick={onAccept} className="rounded-full">
        <Check />
      </Button>
    </span>
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "relative isolate rounded-lg px-2.5 py-1 text-[13.5px] transition-colors",
        active ? "font-medium text-fg" : "text-muted hover:bg-hover hover:text-fg",
      )}
    >
      {/* The highlight slides between tabs. */}
      {active && <motion.span layoutId="friends-tab" transition={spring.snappy} className="absolute inset-0 -z-10 rounded-lg selected" />}
      {children}
    </button>
  );
}

function FriendRow({ contact: c }: { contact: Contact }) {
  const navigate = useNavigate();
  const chats = useChats().data ?? [];
  const chat = chats.find((x) => x.kind === "direct" && x.members.some((m) => m.identityId === c.identityId));
  const message = () => chat && navigate({ to: "/direct/$chatId", params: { chatId: chat.id } });
  const actions = usePeopleActions();
  const router = useRouter();
  const menu = useContextMenu();
  const profile = useProfileTrigger(c.identityId);
  return (
    <li
      onContextMenu={(e) => menu.open(e, [...(chat && !c.blocked ? [{ label: "Open in new tab", icon: <NewTabIcon />, run: () => router.history.push(chatPath(chat.id), { newChatTab: true }) }] : []), ...personItems(c, actions, { chatId: chat?.id })])}
      style={{ "--tint": c.color } as CSSProperties}
      // Under the pointer, the row takes a little of their colour.
      className="group flex items-center gap-3 rounded-xl px-2.5 py-2.5 transition-colors duration-[120ms] hover:bg-[color-mix(in_oklab,var(--tint)_13%,transparent)]">
      <span {...profile} aria-label={`${c.name}'s profile`} className="cursor-pointer rounded-[12px]">
        <Avatar name={c.name} color={c.color} src={c.avatar} status={c.presence} />
      </span>
      <button type="button" onClick={message} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <span className="min-w-0">
          <span className="block truncate font-medium text-fg">{c.name}</span>
          <PresenceLabel presence={c.presence} status={c.status} game={c.game} className="block truncate text-[12.5px] text-faint" />
        </span>
      </button>
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Message ${c.name}`}
        data-tooltip="Message"
        onClick={message}
        className="rounded-full bg-surface-2 hover:bg-volt hover:text-on-volt"
      >
        <MessageCircle />
      </Button>
      <FriendMenu contact={c} />
      {menu.menu}
    </li>
  );
}

function FriendMenu({ contact: c }: { contact: Contact }) {
  const placeMenu = useMenuPosition();
  const [open, setOpen] = useState(false);
  const actions = usePeopleActions();
  const box = useRef<HTMLDivElement>(null);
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
  const item = "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13.5px] hover:bg-hover";
  return (
    <div ref={box} className="relative">
      <Button
        variant="ghost"
        size="icon"
        aria-label="More"
        aria-expanded={open}
        data-tooltip="More"
        onClick={() => setOpen((o) => !o)}
        className="rounded-full bg-surface-2"
      >
        <MoreVertical />
      </Button>
      <AnimatePresence>
      {open && (
        <motion.div
          {...popDown}
          style={{ transformOrigin: "top right" }}
          ref={placeMenu}
            role="menu"
          className="absolute top-full right-0 z-30 mt-1 w-56 rounded-xl border border-line bg-surface p-1 shadow-pane"
        >
          <div className="px-2.5 pt-1.5 pb-1 text-[11.5px] text-faint">Safety code</div>
          <div className="flex items-center gap-2 px-2.5 pb-2 font-mono text-[12.5px] text-muted" data-selectable>
            <ShieldCheck className="size-3.5 shrink-0" /> {c.safetyCode}
          </div>
          <div className="my-1 h-px bg-line" />
          <button
            type="button"
            role="menuitem"
            className={cn(item, "text-danger")}
            onClick={() => {
              setOpen(false);
              void actions.removeFriend(c);
            }}
          >
            <UserMinus className="size-4" /> Remove friend
          </button>
          <button
            type="button"
            role="menuitem"
            className={cn(item, "text-danger")}
            onClick={() => {
              setOpen(false);
              void actions.block(c);
            }}
          >
            <Ban className="size-4" /> Block
          </button>
        </motion.div>
      )}
      </AnimatePresence>
    </div>
  );
}

function Empty({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="mx-auto mt-16 flex max-w-sm flex-col items-center text-center">
      <LogoMark className="size-12" />
      <h2 className="mt-5 font-display text-2xl font-semibold tracking-tight">Add a friend to start chatting</h2>
      <p className="mt-2 text-muted">Share your link or QR code. Messages go straight from your device to theirs.</p>
      <Button variant="primary" className="mt-5" onClick={onAdd}>
        <UserPlus /> Add friend
      </Button>
    </div>
  );
}
