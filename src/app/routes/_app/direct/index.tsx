import { useEffect, useRef, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Ban, Check, MessageCircle, MoreVertical, X, Search, ShieldCheck, UserMinus, UserPlus, Users } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Avatar, Button, LogoMark, Pane, PaneHeader, cn, collapse, popDown, spring } from "@selfchat/ui";
import type { ChatSummary, Contact } from "../../../core/api";
import { useChats, useContacts } from "../../../core/queries";
import { useUi } from "../../../core/ui-store";
import { PresenceLabel } from "../../../components/presence-label";
import { personItems, useContextMenu, usePeopleActions } from "../../../components/people";

export const Route = createFileRoute("/_app/direct/")({
  component: Friends,
});


type Tab = "online" | "all";

/** Your friends: who's online, everyone, and adding someone new. */
function Friends() {
  const open = useUi((s) => s.open);
  const contacts = useContacts().data ?? [];
  const requests = (useChats().data ?? []).filter((c) => c.request);
  const [tab, setTab] = useState<Tab>("online");
  const [query, setQuery] = useState("");
  const shown = contacts
    .filter((c) => tab === "all" || c.presence === "online" || c.presence === "away" || c.presence === "busy")
    .filter((c) => c.name.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <Pane className="min-w-0 flex-1">
      <PaneHeader className="gap-1.5">
        <Users className="size-4 text-muted" />
        <h2 className="mr-2 font-medium">Friends</h2>
        <span className="mr-1 h-4 w-px bg-line" aria-hidden />
        <TabButton active={tab === "online"} onClick={() => setTab("online")}>
          Online
        </TabButton>
        <TabButton active={tab === "all"} onClick={() => setTab("all")}>
          All
        </TabButton>
        <Button variant="primary" size="sm" className="ml-1" onClick={() => open("addFriend")}>
          <UserPlus /> Add friend
        </Button>
      </PaneHeader>

      <div className="flex-1 overflow-y-auto px-5 py-4">
        <Requests requests={requests} />
        {contacts.length === 0 ? (
          requests.length === 0 &&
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
            <h3 className="mt-5 mb-1 px-1 text-[12px] font-medium tracking-wide text-muted uppercase">
              {tab === "online" ? "Online" : "All friends"} — {shown.length}
            </h3>
            <ul>
              {shown.map((c) => (
                <FriendRow key={c.identityId} contact={c} />
              ))}
            </ul>
            {shown.length === 0 && (
              <p className="px-1 py-8 text-center text-muted">
                {query ? "No friends match that." : tab === "online" ? "No one's online right now." : "No friends yet."}
              </p>
            )}
          </>
        )}
      </div>
    </Pane>
  );
}

/** Friend requests: people who wrote to you but aren't your friends yet. */
function Requests({ requests }: { requests: ChatSummary[] }) {
  const navigate = useNavigate();
  const actions = usePeopleActions();
  return (
    <AnimatePresence initial={false}>
      {requests.length > 0 && (
        <motion.section key="requests" {...collapse} className="mb-5 overflow-hidden">
          <h3 className="mb-1 px-1 text-[12px] font-medium tracking-wide text-muted uppercase">Friend requests — {requests.length}</h3>
          <ul className="flex flex-col gap-1.5">
            <AnimatePresence initial={false}>
              {requests.map((chat) => {
                const c = chat.members[0];
                if (!c) return null;
                const open = () => navigate({ to: "/direct/$chatId", params: { chatId: chat.id } });
                return (
                  <motion.li
                    key={chat.id}
                    layout
                    {...collapse}
                    className="flex items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5"
                  >
                    <button type="button" onClick={open} className="flex min-w-0 flex-1 items-center gap-3 text-left" data-tooltip="Read their message">
                      <Avatar name={c.name} color={c.color} src={c.avatar} />
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-fg">{c.name}</span>
                        <span className="block truncate text-[12.5px] text-muted">
                          {chat.lastMessage?.body || "Wants to be friends"}
                        </span>
                      </span>
                    </button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Decline ${c.name}`}
                      data-tooltip="Decline"
                      onClick={() => void actions.decline(c)}
                      className="rounded-full bg-surface-2 hover:text-danger"
                    >
                      <X />
                    </Button>
                    <Button
                      variant="primary"
                      size="icon"
                      aria-label={`Approve ${c.name}`}
                      data-tooltip="Approve"
                      onClick={() => void actions.approve(c)}
                      className="rounded-full"
                    >
                      <Check />
                    </Button>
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
      {active && <motion.span layoutId="friends-tab" transition={spring.snappy} className="absolute inset-0 -z-10 rounded-lg bg-surface-2" />}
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
  const menu = useContextMenu();
  return (
    <li
      onContextMenu={(e) => menu.open(e, personItems(c, actions, { chatId: chat?.id }))}
      className="group flex items-center gap-3 border-t border-line px-1 py-2.5 hover:rounded-xl hover:border-transparent hover:bg-hover [&+li]:hover:border-transparent">
      <button type="button" onClick={message} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <Avatar
          name={c.name}
          color={c.color}
          src={c.avatar}
          status={c.presence}
        />
        <span className="min-w-0">
          <span className="block truncate font-medium text-fg">{c.name}</span>
          <PresenceLabel presence={c.presence} className="block truncate text-[12.5px] text-faint" />
        </span>
      </button>
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Message ${c.name}`}
        data-tooltip="Message"
        onClick={message}
        className="rounded-full bg-surface-2"
      >
        <MessageCircle />
      </Button>
      <FriendMenu contact={c} />
      {menu.menu}
    </li>
  );
}

function FriendMenu({ contact: c }: { contact: Contact }) {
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
