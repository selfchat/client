import { useMenuPosition } from "@selfchat/ui";
/**
 * A person's profile card: opens next to their picture or name when you
 * click it (in messages, member lists, the Friends page), and for you too.
 * Their picture and status, username, custom status, About me and the
 * groups you share, with Message (or Add friend) and more.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useParams } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { Ban, Check, Flag, MessageCircle, MoreHorizontal, Pencil, ShieldCheck, UserMinus, UserPlus, Users } from "@selfchat/ui/icons";
import { Avatar, Button, cn, pop, popDown, useFocusTrap } from "@selfchat/ui";
import { nameStyle } from "../lib/readable-colors";
import type { Contact, Presence, UserStatus } from "../core/api";
import { useAppState, useChats, useContacts } from "../core/queries";
import { canBan, canRemove, findMember, isBelowMe, may, memberContact, useCommunities } from "../core/communities";
import { RolePills } from "./community-roles";
import { useUi } from "../core/ui-store";
import { statusText } from "./custom-status";
import { bannerStyle } from "../lib/banner";
import { personItems, usePeopleActions, type MenuItem } from "./people";
import { useCommunityAction } from "./community-dialogs";
import { PRESENCE_TEXT } from "./presence-label";
import { useMyStatus } from "./status-menu";
import { ProfileStream } from "./call-stage";

const WIDTH = 320;
const EDGE = 12;

const PRESENCE_OF: Record<UserStatus, Presence> = {
  online: "online",
  away: "away",
  doNotDisturb: "busy",
  invisible: "offline",
};

/** Props that make a picture or name open someone's profile card. */
export function useProfileTrigger(identity: string | null | undefined) {
  const openProfile = useUi((s) => s.openProfile);
  if (!identity) return {};
  const toggle = (el: HTMLElement) => {
    const { profile, closeProfile } = useUi.getState();
    if (profile?.identity === identity) closeProfile();
    else openProfile(identity, el.getBoundingClientRect());
  };
  return {
    role: "button" as const,
    tabIndex: 0,
    "aria-label": undefined,
    "data-profile-trigger": identity,
    onClick: (e: React.MouseEvent<HTMLElement>) => {
      e.stopPropagation();
      toggle(e.currentTarget);
    },
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggle(e.currentTarget);
      }
    },
    className: "cursor-pointer",
  };
}

/** Where profile cards appear. Mount once. */
export function ProfileCardLayer() {
  const card = useUi((s) => s.profile);
  const close = useUi((s) => s.closeProfile);
  return createPortal(
    <AnimatePresence>{card && <ProfileCard key={card.identity + card.at} identity={card.identity} anchor={card.anchor} onClose={close} />}</AnimatePresence>,
    document.body,
  );
}

function ProfileCard({ identity, anchor, onClose }: { identity: string; anchor: DOMRect; onClose: () => void }) {
  const placeMenu = useMenuPosition();
  const state = useAppState().data;
  const contacts = useContacts().data ?? [];
  const chats = useChats().data ?? [];
  const mine = useMyStatus();
  const navigate = useNavigate();
  const actions = usePeopleActions();
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; origin: string } | null>(null);
  const [more, setMore] = useState(false);
  useFocusTrap(box, true);
  useEffect(() => {
    requestAnimationFrame(() => box.current?.querySelector<HTMLElement>("button")?.focus());
  }, []);

  const me = state?.profile;
  const isMe = me?.identityId === identity;
  // The community you're looking at, unless it was opened for another.
  const onScreen = useParams({ strict: false }).communityId;
  const communityId = useUi((s) => s.profile?.communityId) ?? onScreen;
  // Their roles can change while the card is open.
  useCommunities((s) => s.communities);
  const ownCommunity = useCommunities((s) => isMe && communityId ? s.communities.find((c) => c.id === communityId) : undefined);
  const self = ownCommunity?.members.find((m) => m.id === ownCommunity.me);
  // Someone from one of your communities, if that's where you know them from.
  const fromCommunity = isMe ? null : findMember(identity, communityId);
  const requested = useCommunities((s) => s.requested.includes(identity));
  const requestFriend = useCommunities((s) => s.request);
  const [note, setNote] = useState(false);
  // Made once: the card places itself again whenever this changes.
  const communityMember = fromCommunity?.member;
  const communityContact = useMemo(() => (communityMember ? memberContact(communityMember) : undefined), [communityMember]);
  const contact: Contact | undefined =
    contacts.find((c) => c.identityId === identity) ??
    chats.flatMap((c) => c.members).find((m) => m.identityId === identity) ??
    communityContact;
  const editRoles = (id: string) => {
    onClose();
    showCommunityDialog("memberRoles", id, self?.id ?? identity);
  };

  // Next to what was clicked, flipping to the left near the right edge and
  // kept on screen.
  useLayoutEffect(() => {
    const right = anchor.right + 8 + WIDTH <= window.innerWidth - EDGE;
    const left = right ? anchor.right + 8 : Math.max(EDGE, anchor.left - 8 - WIDTH);
    const beside = right || anchor.left >= WIDTH + 8 + EDGE;
    const above = anchor.top - EDGE - 8;
    const below = window.innerHeight - anchor.bottom - EDGE - 8;
    const available = beside ? window.innerHeight - EDGE * 2 : Math.max(above, below);
    if (box.current) box.current.style.maxHeight = Math.max(0, available) + "px";
    const height = box.current?.offsetHeight ?? 360;
    const preferred = beside ? anchor.top : below >= above ? anchor.bottom + 8 : anchor.top - height - 8;
    const top = Math.max(EDGE, Math.min(preferred, window.innerHeight - height - EDGE));
    setPos({ left, top, origin: right ? "top left" : "top right" });
  }, [anchor, contact, more]);

  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest<HTMLElement>("[data-profile-trigger]")?.dataset.profileTrigger === identity) return;
      if (!box.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
      window.removeEventListener("resize", onClose);
    };
  }, [identity, onClose]);

  if (!isMe && !contact) return null;
  const name = isMe ? me!.name : contact!.name;
  const color = isMe ? me!.color : contact!.color;
  const avatar = isMe ? me!.avatar : contact!.avatar;
  const nameColor = isMe ? me!.nameColor : contact!.nameColor;
  const about = isMe ? me!.about : contact!.about;
  const custom = statusText(isMe ? me!.status : contact!.status);
  // Only friends share their status.
  const presence: Presence | undefined = isMe
    ? PRESENCE_OF[mine.shown]
    : contact!.friend && !contact!.blocked
      ? contact!.presence
      : undefined;
  const shared = chats.filter((c) => c.kind === "group" && !c.invitedBy && c.members.some((m) => m.identityId === identity));
  const direct = chats.find((c) => c.kind === "direct" && c.members.some((m) => m.identityId === identity));

  // Owners and moderators can remove or ban them from the community you know them from.
  const showCommunityDialog = useCommunityAction();
  const moderation: MenuItem[] = [];
  if (fromCommunity) {
    const { community: c, member } = fromCommunity;
    if (may(c, "manageRoles") && isBelowMe(c, member)) moderation.push({ label: "Roles", icon: <ShieldCheck />, run: () => showCommunityDialog("memberRoles", c.id, identity) });
    moderation.push({ label: `Report to ${c.name}`, icon: <Flag />, run: () => showCommunityDialog("report", c.id, `member:${identity}`) });
    if (canRemove(c, member)) moderation.push({ label: `Remove from ${c.name}`, icon: <UserMinus />, danger: true, run: () => showCommunityDialog("removeMember", c.id, identity) });
    if (canBan(c, member)) moderation.push({ label: `Ban from ${c.name}`, icon: <Ban />, danger: true, run: () => showCommunityDialog("banMember", c.id, identity) });
  }

  const go = (fn: () => void) => () => {
    onClose();
    fn();
  };

  return (
    <motion.div
      ref={box}
      {...pop}
      role="dialog"
      aria-modal="false"
      tabIndex={-1}
      aria-label={`${name}'s profile`}
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? 0, width: WIDTH, transformOrigin: pos?.origin }}
      className="fixed z-[60] max-h-[calc(100dvh-16px)] max-w-[calc(100vw-16px)] overflow-y-auto rounded-[18px] border border-line bg-pane shadow-pane"
    >
      {/* A banner in their colour, softened so text on the card stays calm. */}
      <div className="h-[72px]" style={bannerStyle(isMe ? me!.banner : contact!.banner, color)} />
      {!isMe && (
        <div className="absolute top-2.5 right-2.5">
          <button
            type="button"
            aria-label="More"
            aria-expanded={more}
            data-tooltip="More"
            onClick={() => setMore((m) => !m)}
            className="flex size-8 items-center justify-center rounded-full bg-black/35 text-white/90 hover:bg-black/50"
          >
            <MoreHorizontal className="size-4" />
          </button>
          <AnimatePresence>
            {more && (
              <motion.div
                {...popDown}
                style={{ transformOrigin: "top right" }}
                ref={placeMenu}
                role="menu"
                className="absolute top-full right-0 z-10 mt-1.5 w-48 rounded-xl border border-line bg-surface p-1 shadow-pane"
              >
                {[...personItems(contact!, actions, { chatId: direct?.id }), ...moderation].map((it) => (
                  <button
                    key={it.label}
                    type="button"
                    role="menuitem"
                    onClick={go(it.run)}
                    className={cn(
                      "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13.5px] hover:bg-hover [&_svg]:size-4",
                      it.danger && "text-danger",
                    )}
                  >
                    {it.icon} {it.label}
                  </button>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}
      <div className="px-4 pb-4">
        <div className="-mt-10 w-fit rounded-[30px] bg-pane p-1">
          <Avatar name={name} color={color} src={avatar} size="xl" status={presence} />
        </div>
        <h3 className="mt-2 truncate font-display text-lg font-semibold tracking-tight">
          <span style={nameStyle(nameColor).style} className={nameStyle(nameColor).className}>
            {name}
          </span>
          {isMe && <span className="ml-1.5 text-[13px] font-normal text-faint">(you)</span>}
        </h3>
        <p className="text-[12.5px] text-faint">
          {isMe
            ? PRESENCE_TEXT[PRESENCE_OF[mine.shown]]
            : contact!.blocked
              ? "Blocked"
              : contact!.friend
                ? PRESENCE_TEXT[contact!.presence]
                : "Not your friend yet"}
        </p>
        {custom && <p className="mt-2 rounded-xl bg-surface px-3 py-2 text-[13px]">{custom}</p>}
        <ProfileStream identity={identity} name={name} you={isMe} onWatch={onClose} />
        {about && (
          <div className="mt-3">
            <h4 className="text-[11.5px] font-medium tracking-wide text-faint uppercase">About me</h4>
            <p className="mt-1 text-[13px] leading-relaxed whitespace-pre-wrap text-fg/90">{about}</p>
          </div>
        )}
        {ownCommunity && (
          <div className="mt-3 text-[13px]">
            <h4 className="font-medium">{ownCommunity.name}</h4>
            {self && (
              <div className="mt-1.5">
                <RolePills community={ownCommunity} member={self} onEdit={() => editRoles(ownCommunity.id)} />
              </div>
            )}
          </div>
        )}
        {fromCommunity && (
          <div className="mt-3">
            <RolePills community={fromCommunity.community} member={fromCommunity.member} onEdit={() => editRoles(fromCommunity.community.id)} />
          </div>
        )}
        {!isMe && (shared.length > 0 || contact!.friend || fromCommunity) && (
          <div className="mt-3 flex flex-col gap-1.5 text-[12.5px] text-muted">
            {fromCommunity && (
              <span className="flex items-center gap-2">
                <Users className="size-3.5 shrink-0 text-faint" />
                <span className="truncate">
                  Member of {fromCommunity.community.name}
                </span>
              </span>
            )}
            {shared.length > 0 && (
              <span className="flex items-center gap-2">
                <Users className="size-3.5 shrink-0 text-faint" />
                <span className="truncate">
                  {shared.length === 1 ? "In " : `In ${shared.length} groups with you: `}
                  {shared.slice(0, 3).map((c) => c.title).join(", ")}
                  {shared.length > 3 && "…"}
                </span>
              </span>
            )}
            {contact!.friend && (
              <span className="flex items-center gap-2" data-tooltip="Compare it with them to check it's really them">
                <ShieldCheck className="size-3.5 shrink-0 text-faint" />
                Safety code starts {contact!.safetyCode.split(" ")[0]}
              </span>
            )}
          </div>
        )}
        <div className="mt-4">
          {isMe ? (
            <Button className="w-full" onClick={go(() => void navigate({ to: "/settings", hash: "profile" }))}>
              <Pencil /> Edit profile
            </Button>
          ) : contact!.blocked ? null : !direct && !contact!.friend && fromCommunity ? (
            <div className="flex flex-col gap-2">
              <Button variant="primary" className="w-full" onClick={() => setNote(true)}>
                <MessageCircle /> Message
              </Button>
              <Button className="w-full" disabled={requested} onClick={() => requestFriend(identity)}>
                {requested ? <Check /> : <UserPlus />}
                {requested ? "Friend request sent" : "Send a friend request"}
              </Button>
              {note && <p className="text-[12.5px] text-faint">Sample only: this will start a message request to {contact!.name}.</p>}
            </div>
          ) : direct ? (
            <Button variant="primary" className="w-full" onClick={go(() => void navigate({ to: "/direct/$chatId", params: { chatId: direct.id } }))}>
              <MessageCircle /> Message
            </Button>
          ) : (
            <Button variant="primary" className="w-full" onClick={go(() => void actions.befriend(contact!))}>
              <UserPlus /> Add friend
            </Button>
          )}
        </div>
      </div>
    </motion.div>
  );
}
