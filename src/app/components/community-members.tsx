import { CommunityOwnerBadge } from "./community-owner";
/**
 * A community's members, grouped by their highest role (in role order),
 * then Online and Offline. A role's colour shows on the names; click
 * someone for their profile card, or right-click for what you can do.
 */
import { UserRound } from "@selfchat/ui/icons";
import { Avatar, Pane, PaneHeader, cn } from "@selfchat/ui";
import { useChats, useContacts, useProfile } from "../core/queries";
import { ME, memberContact, roleOf, type Community, type Member, type RoleColor } from "../core/communities";
import { useUi } from "../core/ui-store";
import { useProfileTrigger } from "./profile-card";
import { personItems, useContextMenu, usePeopleActions, type MenuItem } from "./people";
import { statusText } from "./custom-status";
import { bannerStyle } from "../lib/banner";

/** Names in a role's colour. Spelled out so the styles are generated. */
export const ROLE_TEXT: Record<RoleColor, string> = {
  volt: "text-role-volt",
  aqua: "text-role-aqua",
  sky: "text-role-sky",
  lilac: "text-role-lilac",
  rose: "text-role-rose",
  amber: "text-role-amber",
};

interface Group {
  key: string;
  label: string;
  members: Member[];
}

/** Role groups first (people who are around), then everyone else online, then offline. */
export function memberGroups(c: Community): Group[] {
  const online = (m: Member) => m.status !== "offline";
  // Each person shows under their highest role that's listed apart.
  const listedRole = (m: Member) =>
    m.owner ? "owner" : c.roles.find((r) => r.listed && !r.owner && !r.everyone && m.roles.includes(r.id))?.id;
  const groups: Group[] = [];
  for (const role of c.roles.filter((r) => r.listed)) {
    const members = c.members.filter((m) => listedRole(m) === role.id && online(m));
    if (members.length) groups.push({ key: role.id, label: role.name, members });
  }
  const rest = c.members.filter((m) => online(m) && !listedRole(m));
  if (rest.length) groups.push({ key: "online", label: "Online", members: rest });
  const offline = c.members.filter((m) => !online(m));
  if (offline.length) groups.push({ key: "offline", label: "Offline", members: offline });
  return groups;
}

export function MembersPane({ community, className }: { community: Community; className?: string }) {
  const groups = memberGroups(community);
  return (
    <Pane className={cn("w-[240px] shrink-0", className)}>
      <PaneHeader>
        <h2 className="flex-1 font-medium">Members</h2>
        <span className="text-[12.5px] text-faint">{community.members.length}</span>
      </PaneHeader>
      <div className="flex-1 overflow-x-hidden overflow-y-auto px-2 pb-3">
        {groups.map((g) => (
          <section key={g.key} aria-label={g.label} className="mt-3">
            <h3 className="px-2 pb-1 text-[12px] tracking-wide text-muted uppercase">
              {g.label} <span className="text-faint">— {g.members.length}</span>
            </h3>
            <ul className="flex flex-col gap-0.5">
              {g.members.map((m) => (
                <MemberRow key={m.id} community={community} member={m} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Pane>
  );
}

function MemberRow({ community, member: m }: { community: Community; member: Member }) {
  const profile = useProfile();
  const identity = m.id === ME ? profile?.identityId : m.id;
  const trigger = useProfileTrigger(identity);
  const openProfile = useUi((s) => s.openProfile);
  const contacts = useContacts().data ?? [];
  const chats = useChats().data ?? [];
  const actions = usePeopleActions();
  const menu = useContextMenu();
  // Right-click: their profile, then what you can do with them (as anywhere else in the app).
  const onContextMenu = (e: React.MouseEvent<HTMLElement>) => {
    if (!identity) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const items: MenuItem[] = [{ label: "View profile", icon: <UserRound />, run: () => openProfile(identity, rect) }];
    if (m.id !== ME) {
      const contact = contacts.find((c) => c.identityId === m.id) ?? memberContact(m);
      const chat = chats.find((x) => x.kind === "direct" && x.members.some((p) => p.identityId === m.id));
      items.push(...personItems(contact, actions, { chatId: chat?.id }));
    }
    menu.open(e, items);
  };
  const role = roleOf(community, m);
  const offline = m.status === "offline";
  // What the app knows of them: you, and people you've added.
  const known = m.id === ME ? profile : contacts.find((c) => c.identityId === m.id);
  const status = statusText(known?.status);
  const banner = known?.banner;
  return (
    <li>
      {menu.menu}
      <span
        {...trigger}
        onContextMenu={onContextMenu}
        className={cn("relative flex items-center gap-2.5 overflow-hidden rounded-[10px] px-2 py-1 hover:bg-hover", trigger.className, offline && "opacity-60")}
        aria-label={`${m.name}${role ? `, ${role.name.replace(/s$/, "")}` : ""}, ${m.status === "busy" ? "do not disturb" : m.status}${status ? `, ${status}` : ""}`}
      >
        {banner && (
          // Their banner, faintly, fading out towards their name.
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0 opacity-25 [mask-image:linear-gradient(to_left,black,transparent_85%)]"
            style={bannerStyle(banner, m.color)}
          />
        )}
        <Avatar name={m.name} color={m.color} size="sm" status={m.status} src={known?.avatar ?? null} />
        <span className="relative min-w-0 flex-1">
          <span className={cn("flex items-center gap-1 text-[14px]", m.roleColor ? ROLE_TEXT[m.roleColor] : "text-fg")}>
            <span className="truncate">{m.name}</span>
            {m.owner && <CommunityOwnerBadge />}
            {m.id === ME && <span className="shrink-0 font-normal text-faint">(you)</span>}
          </span>
          {status && <span className="block truncate text-[12px] text-faint">{status}</span>}
        </span>
      </span>
    </li>
  );
}
