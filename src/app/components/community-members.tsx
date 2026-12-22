import { memberGroups } from "../lib/community-members";
import { useMemo } from "react";
import { CommunityOwnerBadge } from "./community-owner";
/**
 * A community's members, grouped by their highest role (in role order),
 * then Online and Offline. A role's colour shows on the names; click
 * someone for their profile card, or right-click for what you can do.
 */
import { UserRound } from "@selfchat/ui/icons";
import { Avatar, Pane, PaneHeader, cn, statusLabel } from "@selfchat/ui";
import { useChats, useContacts, useProfile } from "../core/queries";
import { roleText } from "./role-color";
import { ME, memberContact, roleOf, type Community, type Member } from "../core/communities";
import { useUi } from "../core/ui-store";
import { useProfileTrigger } from "./profile-card";
import { useContextMenu, type MenuItem } from "./menu";
import { aboutPerson, personItems, usePeopleActions } from "./people";
import { statusText } from "./custom-status";
import { bannerStyle } from "../lib/banner";
import { MembersPlaying } from "./playing-now";
import { DoingLine, doingText, useDoing } from "./member-doing";

export function MembersPane({ community, className }: { community: Community; className?: string }) {
  const groups = useMemo(() => memberGroups(community), [community]);
  const profile = useProfile();
  const contacts = useContacts().data;
  const byId = useMemo(() => new Map(contacts?.map((c) => [c.identityId, c])), [contacts]);
  const chats = useChats().data;
  const actions = usePeopleActions();
  const menu = useContextMenu();
  const openMenu = (e: React.MouseEvent<HTMLElement>, m: Member) => {
    const identity = m.id === ME ? profile?.identityId : m.id;
    if (!identity) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const items: MenuItem[] = [{ label: "View profile", icon: <UserRound />, run: () => useUi.getState().openProfile(identity, rect) }];
    if (m.id !== ME) {
      const contact = byId.get(m.id) ?? memberContact(m);
      const chat = chats?.find((x) => x.kind === "direct" && x.members.some((p) => p.identityId === m.id));
      items.push(...personItems(contact, actions, { chatId: chat?.id }));
    }
    const known = m.id === ME ? profile : byId.get(m.id);
    menu.open(e, items, { about: aboutPerson({ name: m.name, color: m.color, avatar: known?.avatar }) });
  };
  return (
    <Pane className={cn("w-[240px] shrink-0", className)}>
      {menu.menu}
      <PaneHeader>
        <h2 className="flex-1 font-medium">Members</h2>
        <span className="text-[12.5px] text-faint">{community.members.length}</span>
      </PaneHeader>
      <div className="flex-1 overflow-x-hidden overflow-y-auto px-2 pb-3">
        <MembersPlaying community={community} />
        {groups.map((g) => (
          <section key={g.key} aria-label={g.label} className="mt-3">
            <h3 className="px-2 pb-1 text-[12.5px] font-medium text-muted">
              {g.label} <span className="text-faint">— {g.members.length}</span>
            </h3>
            <ul className="flex flex-col gap-0.5">
              {g.members.map((m) => (
                <MemberRow key={m.id} community={community} member={m} known={m.id === ME ? profile : byId.get(m.id)} onContextMenu={(e) => openMenu(e, m)} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Pane>
  );
}

function MemberRow({ community, member: m, known, onContextMenu }: {
  community: Community;
  member: Member;
  known: ReturnType<typeof useProfile> | import("../core/api").Contact | undefined;
  onContextMenu: React.MouseEventHandler<HTMLElement>;
}) {
  const trigger = useProfileTrigger(m.id === ME ? known?.identityId : m.id);
  const role = roleOf(community, m);
  const color = roleText(m.roleColor);
  const offline = m.status === "offline";
  // What the app knows of them: you, and people you've added.
  const status = statusText(known?.status);
  const banner = known?.banner;
  const doing = useDoing(community, m.id);
  return (
    <li className="[content-visibility:auto] [contain-intrinsic-size:auto_40px]">
      <span
        {...trigger}
        onContextMenu={onContextMenu}
        className={cn("relative flex items-center gap-2.5 overflow-hidden rounded-[10px] px-2 py-1 hover:bg-hover", trigger.className, offline && "opacity-60")}
        aria-label={`${m.name}${role ? `, ${role.name}` : ""}, ${statusLabel(m.status, m.phone).toLowerCase()}${doing ? `, ${doingText(doing)}` : ""}${status ? `, ${status}` : ""}`}
      >
        {banner && (
          // Their banner, faintly, fading out towards their name.
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0 opacity-25 [mask-image:linear-gradient(to_left,black,transparent_85%)]"
            style={bannerStyle(banner, m.color)}
          />
        )}
        <Avatar name={m.name} color={m.color} size="sm" status={m.status} phone={m.phone} src={known?.avatar ?? null} />
        <span className="relative min-w-0 flex-1">
          <span style={color.style} className={cn("flex items-center gap-1 text-[14px]", color.className)}>
            <span className="truncate">{m.name}</span>
            {m.owner && <CommunityOwnerBadge />}
            {m.id === ME && <span className="shrink-0 font-normal text-faint">(you)</span>}
          </span>
          {doing ? (
            <DoingLine doing={doing} you={m.id === ME} />
          ) : (
            status && <span className="block truncate text-[12px] text-faint">{status}</span>
          )}
        </span>
      </span>
    </li>
  );
}
