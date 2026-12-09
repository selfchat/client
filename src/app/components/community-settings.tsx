/**
 * Community settings: one window over the app, with sections down the
 * left (Overview; People: Members, Roles, Invites; Moderation: Reports)
 * and Leave community at the bottom. Only the sections you may use show.
 * Escape or the close button leaves it; dialogs (a role, someone's roles,
 * removing someone) open over it.
 */
import { useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { useNavigate } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { Flag, Link, LogOut, MoreHorizontal, Search, Settings, ShieldCheck, Users, X, UserRound, UserPlus, UserMinus, Ban } from "@selfchat/ui/icons";
import { Avatar, Button, Select, cn, fade, pop, spring, useFocusTrap } from "@selfchat/ui";
import { canBan, canRemove, isBelowMe, may, memberContact, ME, roleOf, useCommunities, type Community, type Member } from "../core/communities";
import { errorMessage } from "../core/api";
import { useChats, useContacts, useProfile } from "../core/queries";
import { useUi } from "../core/ui-store";
import { InvitesList, OverviewSection, useCommunityDialog, type SettingsSection } from "./community-dialogs";
import { RolesSection } from "./community-roles";
import { ReportsSection } from "./community-reports";
import { ROLE_TEXT } from "./community-members";
import { personItems, useContextMenu, usePeopleActions, type MenuItem } from "./people";

interface Section {
  id: SettingsSection;
  label: string;
  description: (c: Community) => string;
  icon: ComponentType<{ className?: string }>;
  group: string;
  shown: (c: Community) => boolean;
}

const SECTIONS: Section[] = [
  { id: "overview", label: "Overview", group: "", icon: Settings, shown: () => true, description: (c) => `How ${c.name} is set up.` },
  { id: "members", label: "Members", group: "People", icon: Users, shown: () => true, description: (c) => `Everyone in ${c.name}, and what you can do with them.` },
  {
    id: "roles",
    label: "Roles",
    group: "People",
    icon: ShieldCheck,
    shown: () => true,
    description: () => "What people may do. Higher roles come first; you can change the ones below yours.",
  },
  { id: "invites", label: "Invites", group: "People", icon: Link, shown: (c) => may(c, "invite"), description: () => "Invite links that still work, and who made them." },
  {
    id: "reports",
    label: "Reports",
    group: "Moderation",
    icon: Flag,
    shown: (c) => may(c, "manageMessages"),
    description: (c) => `Messages and people reported in ${c.name}, until someone deals with them.`,
  },
];

/** Mount once, in the app's layout. */
export function CommunitySettingsWindow() {
  const at = useCommunityDialog((s) => s.settings);
  const close = useCommunityDialog((s) => s.closeSettings);
  const community = useCommunities((s) => s.communities.find((c) => c.id === at?.communityId));
  // Gone (you left it): close.
  useEffect(() => {
    if (at && !community) close();
  }, [at, community, close]);
  return <AnimatePresence>{at && community && <SettingsWindow key={community.id} community={community} section={at.section} onClose={close} />}</AnimatePresence>;
}

function SettingsWindow({ community: c, section, onClose }: { community: Community; section: SettingsSection; onClose: () => void }) {
  const open = useCommunityDialog((s) => s.openSettings);
  const dialogOpen = useCommunityDialog((s) => s.kind !== null);
  const navigate = useNavigate();
  const leave = useCommunities((s) => s.leave);
  const box = useRef<HTMLDivElement>(null);
  useFocusTrap(box, true);
  // Focus moves into the window, so keys (Escape) reach it, not the message bar behind.
  useEffect(() => {
    box.current?.querySelector<HTMLElement>("nav [aria-current=page]")?.focus({ focusVisible: false } as FocusOptions);
  }, []);
  const shown = SECTIONS.filter((s) => s.shown(c));
  const current = shown.find((s) => s.id === section) ?? shown[0]!;
  const groups = [...new Set(shown.map((s) => s.group))];
  // Escape closes the window, unless a dialog over it takes it first.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !useCommunityDialog.getState().kind && !e.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  const leaveIt = () => {
    if (!confirm(`Leave ${c.name}? You can join again with a new invite.`)) return;
    leave(c.id)
      .then(() => {
        onClose();
        void navigate({ to: "/communities" });
      })
      .catch((e) => alert(errorMessage(e)));
  };
  return (
    <motion.div {...fade} className="fixed inset-0 z-40 bg-ground/80 backdrop-blur-[2px]" aria-hidden={dialogOpen || undefined}>
      <motion.div
        ref={box}
        {...pop}
        role="dialog"
        aria-modal="true"
        aria-label={`${c.name} settings`}
        className="absolute inset-2 flex gap-2 max-md:flex-col"
      >
        <nav aria-label="Community settings" className="flex w-[240px] shrink-0 flex-col rounded-[14px] border border-line bg-pane shadow-pane max-md:w-full">
          <div className="flex items-center gap-2.5 px-4 pt-4 pb-3">
            <Avatar name={c.name} color={c.color} size="sm" className="rounded-[10px]" />
            <span className="min-w-0 flex-1 truncate font-display font-semibold">{c.name}</span>
          </div>
          <div className="flex-1 overflow-y-auto px-2 pb-2 max-md:flex max-md:gap-1 max-md:overflow-x-auto">
            {groups.map((g) => (
              <div key={g || "top"} className={cn(g && "mt-4 max-md:mt-0")}>
                {g && <div className="px-3 pb-1 text-[11.5px] font-medium tracking-wide text-faint uppercase max-md:hidden">{g}</div>}
                <div className="flex flex-col gap-0.5 max-md:flex-row">
                  {shown
                    .filter((s) => s.group === g)
                    .map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        aria-current={s.id === current.id ? "page" : undefined}
                        onClick={() => open(c.id, s.id)}
                        className={cn(
                          "relative isolate flex items-center gap-2.5 rounded-[10px] px-3 py-[7px] text-left text-[13.5px] whitespace-nowrap",
                          s.id === current.id ? "text-fg" : "text-muted hover:bg-hover hover:text-fg",
                        )}
                      >
                        {s.id === current.id && (
                          <motion.span layoutId="community-settings-nav" transition={spring.snappy} className="absolute inset-0 -z-10 rounded-[10px] bg-surface-2" />
                        )}
                        <s.icon className={cn("size-4 shrink-0", s.id === current.id ? "text-volt-text" : "text-faint")} />
                        {s.label}
                      </button>
                    ))}
                </div>
              </div>
            ))}
          </div>
          <div className="border-t border-line p-2 max-md:hidden">
            <button
              type="button"
              onClick={leaveIt}
              className="flex w-full items-center gap-2.5 rounded-[10px] px-3 py-[7px] text-left text-[13.5px] text-danger hover:bg-danger/10"
            >
              <LogOut className="size-4" />
              Leave community
            </button>
          </div>
        </nav>
        <section className="relative flex min-w-0 flex-1 flex-col rounded-[14px] border border-line bg-pane shadow-pane">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            data-tooltip="Close (Esc)"
            className="absolute top-4 right-4 z-10 flex size-9 items-center justify-center rounded-full border border-line text-muted hover:bg-hover hover:text-fg"
          >
            <X className="size-4" />
          </button>
          <div className="flex-1 overflow-y-auto">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div key={current.id} {...fade} className="mx-auto flex max-w-[720px] flex-col gap-5 px-10 py-9 max-md:px-4 max-md:py-4">
                <header>
                  <h2 className="font-display text-[22px] font-semibold tracking-tight">{current.label}</h2>
                  <p className="mt-1 text-[13.5px] text-muted">{current.description(c)}</p>
                </header>
                <SectionBody community={c} section={current.id} onClose={onClose} />
              </motion.div>
            </AnimatePresence>
          </div>
        </section>
      </motion.div>
    </motion.div>
  );
}

function SectionBody({ community: c, section, onClose }: { community: Community; section: SettingsSection; onClose: () => void }) {
  const show = useCommunityDialog((s) => s.show);
  switch (section) {
    case "overview":
      return <OverviewSection community={c} />;
    case "members":
      return <MembersSection community={c} />;
    case "roles":
      return <RolesSection community={c} onOpenRole={(id) => show("role", c.id, id)} />;
    case "invites":
      return (
        <div className="flex flex-col gap-3">
          <div className="flex justify-end">
            <Button variant="primary" onClick={() => show("invite", c.id)}>
              <UserPlus /> Invite people
            </Button>
          </div>
          <InvitesList community={c} />
        </div>
      );
    case "reports":
      return <ReportsSection community={c} onClose={onClose} onRemove={(id) => show("removeMember", c.id, id)} />;
  }
}

/** Everyone in the community: search, a role to show, and what you can do with each. */
function MembersSection({ community: c }: { community: Community }) {
  const [query, setQuery] = useState("");
  const [role, setRole] = useState("all");
  const q = query.trim().toLowerCase();
  const roles = c.roles.filter((r) => !r.everyone);
  const list = useMemo(
    () =>
      c.members
        .filter((m) => (!q || m.name.toLowerCase().includes(q)) && (role === "all" || (role === "owner" ? m.owner : m.roles.includes(role))))
        .sort((a, b) => b.rank - a.rank || a.name.localeCompare(b.name)),
    [c.members, q, role],
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 max-sm:flex-col max-sm:items-stretch">
        <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-[10px] border border-line bg-surface px-3 focus-within:border-line-strong">
          <Search className="size-3.5 shrink-0 text-faint" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search members"
            aria-label="Search members"
            className="min-w-0 flex-1 bg-transparent text-[13.5px] text-fg outline-none placeholder:text-faint"
          />
        </label>
        <Select
          value={role}
          onChange={(v) => setRole(String(v))}
          label="Show a role"
          options={[{ value: "all", label: "Every role" }, ...roles.map((r) => ({ value: r.owner ? "owner" : r.id, label: r.name }))]}
        />
      </div>
      <p className="text-[12.5px] text-faint">{list.length === 1 ? "1 member" : `${list.length} members`}</p>
      {list.length ? (
        <ul className="rounded-2xl border border-line bg-surface px-2 py-1">
          {list.map((m) => (
            <MemberLine key={m.id} community={c} member={m} />
          ))}
        </ul>
      ) : (
        <p className="py-6 text-center text-[13px] text-faint">Nobody matches.</p>
      )}
    </div>
  );
}

/** A member, their roles, and the same menu as the member list, plus Roles, Remove and Ban when you may. */
function MemberLine({ community: c, member: m }: { community: Community; member: Member }) {
  const profile = useProfile();
  const contacts = useContacts().data ?? [];
  const chats = useChats().data ?? [];
  const actions = usePeopleActions();
  const openProfile = useUi((s) => s.openProfile);
  const show = useCommunityDialog((s) => s.show);
  const menu = useContextMenu();
  const identity = m.id === ME ? profile?.identityId : m.id;
  const known = m.id === ME ? profile : contacts.find((x) => x.identityId === m.id);
  const role = roleOf(c, m);
  const tags = c.roles.filter((r) => !r.everyone && !r.owner && m.roles.includes(r.id));
  const items = (rect: DOMRect): MenuItem[] => {
    const list: MenuItem[] = [];
    if (identity) list.push({ label: "View profile", icon: <UserRound />, run: () => openProfile(identity, rect) });
    if (m.id !== ME) {
      const contact = contacts.find((x) => x.identityId === m.id) ?? memberContact(m);
      const chat = chats.find((x) => x.kind === "direct" && x.members.some((p) => p.identityId === m.id));
      list.push(...personItems(contact, actions, { chatId: chat?.id }));
    }
    if (may(c, "manageRoles") && isBelowMe(c, m)) list.push({ label: "Roles…", icon: <ShieldCheck />, run: () => show("memberRoles", c.id, m.id) });
    if (canRemove(c, m)) list.push({ label: `Remove from ${c.name}`, icon: <UserMinus />, danger: true, run: () => show("removeMember", c.id, m.id) });
    if (canBan(c, m)) list.push({ label: `Ban from ${c.name}`, icon: <Ban />, danger: true, run: () => show("banMember", c.id, m.id) });
    return list;
  };
  return (
    <li
      className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-hover/60"
      onContextMenu={(e) => menu.open(e, items(e.currentTarget.getBoundingClientRect()))}
    >
      {menu.menu}
      <Avatar name={m.name} color={m.color} size="sm" status={m.status} src={known?.avatar ?? null} />
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate text-[14px] font-medium", m.roleColor ? ROLE_TEXT[m.roleColor] : "text-fg")}>
          {m.name}
          {m.id === ME && <span className="font-normal text-faint"> (you)</span>}
        </span>
        <span className="block truncate text-[12px] text-faint">{m.owner ? "Owner" : tags.length ? tags.map((r) => r.name).join(", ") : role ? role.name : "No roles"}</span>
      </span>
      <button
        type="button"
        aria-label={`More for ${m.name}`}
        data-tooltip="More"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          menu.open({ clientX: r.left - 150, clientY: r.bottom + 4, preventDefault: () => {} }, items(r));
        }}
        className="flex size-8 shrink-0 items-center justify-center rounded-lg text-faint hover:bg-hover hover:text-fg"
      >
        <MoreHorizontal className="size-4" />
      </button>
    </li>
  );
}
