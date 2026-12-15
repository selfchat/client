import { communitySettingsHash, isCommunityEditor, readCommunitySettings } from "../lib/community-settings";
import { useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { Folder, Hash, Volume2, Ban, Flag, Link, LogOut, MoreHorizontal, Pencil, Search, Settings, ShieldCheck, Smile, Trash2, Upload, UserMinus, UserPlus, UserRound, Users, X } from "@selfchat/ui/icons";
import { Avatar, Button, Input, Select, cn, fade, spring } from "@selfchat/ui";
import { api, errorMessage } from "../core/api";
import { EMOJI_FILE_MAX, EMOJI_TYPES, emojiNameFrom, validEmojiName } from "../lib/community-emoji";
import { canManageChannels, canBan, canRemove, isBelowMe, may, memberContact, ME, roleOf, useCommunities, type Community, type CommunityEmoji, type Member } from "../core/communities";
import { useChats, useContacts, useProfile } from "../core/queries";
import { useUi } from "../core/ui-store";
import { InvitesList, OverviewSection, CommunitySettingsEditor, useCommunityAction, useCommunityDialog, type SettingsSection } from "./community-dialogs";
import { RolesSection } from "./community-roles";
import { ReportsSection } from "./community-reports";
import { ROLE_TEXT } from "./community-members";
import { personItems, useContextMenu, usePeopleActions, type MenuItem } from "./people";
import { CommunityOwnerBadge } from "./community-owner";
import { menuAtButton } from "../lib/menu-point";

export function useCommunitySection() {
  const navigate = useNavigate();
  return (community: string, section: SettingsSection) => {
    const dialogs = useCommunityDialog.getState();
    if ("openSettings" in dialogs && typeof dialogs.openSettings === "function") dialogs.openSettings(community, section);
    else void navigate({ to: "/settings", hash: `community/${encodeURIComponent(community)}/${section}` });
  };
}

interface Section {
  id: SettingsSection;
  label: string;
  description: (c: Community) => string;
  icon: ComponentType<{ className?: string }>;
  group: string;
  shown: (c: Community) => boolean;
}

export const SECTIONS: Section[] = [
  { id: "overview", label: "Overview", group: "Community", icon: Settings, shown: () => true, description: (c) => `How ${c.name} is set up.` },
  {
    id: "channels", label: "Channels", group: "Community", icon: Hash, shown: canManageChannels,
    description: () => "Choose a channel or category to change its settings and permissions.",
  },
  {
    id: "emoji",
    label: "Emoji",
    group: "Expression",
    icon: Smile,
    shown: (c) => c.canHaveEmoji && may(c, "manageEmoji"),
    description: (c) => `Emoji of ${c.name}'s own, for everyone here to use as :name:.`,
  },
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

export function CommunitySettingsPage({ hash }: { hash: string }) {
  const { id, page, target } = readCommunitySettings(hash);
  const router = useRouter();
  const community = useCommunities((s) => s.communities.find((c) => c.id === id));
  const close = () => router.history.push(useUi.getState().beforeSettings ?? "/communities");
  if (!community) return <Button onClick={close}>Back to chats</Button>;
  return <SettingsPage key={community.id} community={community} page={page} target={target} onClose={close} />;
}

function SettingsPage({ community: c, page, target, onClose }: { community: Community; page: string; target: string | null; onClose: () => void }) {
  const navigate = useNavigate();
  const leave = useCommunities((s) => s.leave);
  const open = (section: SettingsSection) => void navigate({ to: "/settings", hash: communitySettingsHash(c.id, section), replace: true });
  const box = useRef<HTMLDivElement>(null);
  const editor = isCommunityEditor(page);
  const channelEditor = ["channelSettings", "renameCategory", "permissions"].includes(page);
  const section = channelEditor ? "channels" : page === "role" ? "roles" : page === "memberRoles" ? "members" : page;
  const back = () => channelEditor ? open("channels") : page === "role" ? open("roles") : page === "memberRoles" ? open("members") : onClose();
  const shown = SECTIONS.filter((s) => s.shown(c));
  const current = shown.find((s) => s.id === section) ?? shown[0]!;
  const groups = [...new Set(shown.map((s) => s.group))];
  // Let confirmations and menus handle Escape first.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !useCommunityDialog.getState().kind && !e.defaultPrevented && !document.querySelector('[aria-modal="true"]')) back();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const leaveIt = () => {
    if (!confirm(`Leave ${c.name}? You can join again with a new invite.`)) return;
    leave(c.id)
      .then(() => {
        void navigate({ to: "/communities" });
      })
      .catch((e) => alert(errorMessage(e)));
  };
  return (
    <div className="flex min-h-0 min-w-0 flex-1 gap-2 max-md:flex-col">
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
                        aria-current={s.id === section ? "page" : undefined}
                        onClick={() => open(s.id)}
                        className={cn(
                          "relative isolate flex items-center gap-2.5 rounded-[10px] px-3 py-[7px] text-left text-[13.5px] whitespace-nowrap",
                          s.id === section ? "text-fg" : "text-muted hover:bg-hover hover:text-fg",
                        )}
                      >
                        {s.id === section && (
                          <motion.span layoutId="community-settings-nav" transition={spring.snappy} className="absolute inset-0 -z-10 rounded-[10px] bg-surface-2" />
                        )}
                        <s.icon className={cn("size-4 shrink-0", s.id === section ? "text-volt-text" : "text-faint")} />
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
        <section className="relative flex min-h-0 min-w-0 flex-1 flex-col rounded-[14px] border border-line bg-pane shadow-pane">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            data-tooltip="Close settings"
            className="absolute top-4 right-4 z-10 flex size-9 items-center justify-center rounded-full border border-line text-muted hover:bg-hover hover:text-fg"
          >
            <X className="size-4" />
          </button>
          <div ref={box} className="flex-1 overflow-y-auto">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div key={page + "/" + target} {...fade} onAnimationStart={() => {
                const heading = page === "permissions" && box.current?.querySelector<HTMLElement>("[data-permissions]");
                if (heading) {
                  heading.focus({ preventScroll: true });
                  heading.scrollIntoView({ block: "start" });
                } else box.current?.scrollTo(0, 0);
              }} className="mx-auto flex max-w-[720px] flex-col gap-5 px-10 py-9 max-md:px-4 max-md:py-4">
                {editor ? (
                  <CommunitySettingsEditor community={c} page={page} target={target} back={back} />
                ) : (
                  <>
                    <header className="pr-10">
                      <h2 className="font-display text-[22px] font-semibold tracking-tight">{current.label}</h2>
                      <p className="mt-1 text-[13.5px] text-muted">{current.description(c)}</p>
                    </header>
                    <SectionBody community={c} section={current.id} onClose={onClose} />
                  </>
                )}
              </motion.div>
            </AnimatePresence>
          </div>
        </section>
    </div>
  );
}

function SectionBody({ community: c, section, onClose }: { community: Community; section: SettingsSection; onClose: () => void }) {
  const show = useCommunityAction();
  switch (section) {
    case "overview":
      return <OverviewSection community={c} />;
    case "channels": {
      const row = (id: string, name: string, kind: "category" | "text" | "voice") => {
        const Icon = kind === "category" ? Folder : kind === "voice" ? Volume2 : Hash;
        const label = kind === "category" ? "Category settings" : kind === "voice" ? "Voice channel settings" : "Channel settings";
        return (
          <button key={id} type="button" aria-label={`${label} for ${name}`}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-sm hover:bg-hover"
            onClick={() => show(kind === "category" ? "renameCategory" : "channelSettings", c.id, id)}>
            <Icon className="size-4 shrink-0 text-muted" />
            <span className="flex-1 truncate text-left">{name}</span>
            <Pencil className="size-4 shrink-0 text-muted" />
          </button>
        );
      };
      const channels = (ids: string[]) => ids.map((id) => {
        const channel = c.channels[id];
        return channel && row(id, channel.name, channel.kind);
      });
      return (
        <div className="flex flex-col gap-3">
          {!c.loose.length && !c.categories.length && <p className="text-sm text-muted">No channels yet.</p>}
          {c.loose.length > 0 && <div className="rounded-xl border border-line bg-surface p-1">{channels(c.loose)}</div>}
          {c.categories.map((category) => (
            <div key={category.id} className="rounded-xl border border-line bg-surface p-1">
              {row(category.id, category.name, "category")}
              <div className="pl-5">{channels(category.channels)}</div>
            </div>
          ))}
        </div>
      );
    }
    case "emoji":
      return <EmojiSection community={c} />;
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
  const show = useCommunityAction();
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
    if (may(c, "manageRoles") && isBelowMe(c, m)) list.push({ label: "Roles", icon: <ShieldCheck />, run: () => show("memberRoles", c.id, m.id) });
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
        <span className={cn("flex items-center gap-1 text-[14px] font-medium", m.roleColor ? ROLE_TEXT[m.roleColor] : "text-fg")}>
          <span className="truncate">{m.name}</span>
          {m.owner && <CommunityOwnerBadge />}
          {m.id === ME && <span className="shrink-0 font-normal text-faint">(you)</span>}
        </span>
        <span className="block truncate text-[12px] text-faint">{m.owner ? "Owner" : tags.length ? tags.map((r) => r.name).join(", ") : role ? role.name : "No roles"}</span>
      </span>
      <button
        type="button"
        aria-label={`More for ${m.name}`}
        aria-expanded={menu.expanded}
        data-tooltip="More"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          menu.open(menuAtButton(e, r.left - 150, r.bottom + 4), items(r));
        }}
        className="flex size-8 shrink-0 items-center justify-center rounded-lg text-faint hover:bg-hover hover:text-fg"
      >
        <MoreHorizontal className="size-4" />
      </button>
    </li>
  );
}

/** A picture chosen in the window, read as the core takes it. */
function readPicture(file: File): Promise<{ data: string; mime: string; name: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ data: String(reader.result).split(",", 2)[1] ?? "", mime: file.type, name: file.name });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** The community's own emoji: upload, rename and remove. */
function EmojiSection({ community: c }: { community: Community }) {
  const { addEmoji, removeEmoji } = useCommunities.getState();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const full = c.emoji.length >= 100;
  const upload = async (files: FileList | null) => {
    setError(null);
    const list = [...(files ?? [])];
    if (!list.length) return;
    setBusy(true);
    const taken = c.emoji.map((e) => e.name);
    try {
      for (const f of list) {
        if (!EMOJI_TYPES.includes(f.type)) throw new Error(`${f.name} isn't a PNG, GIF or WebP picture.`);
        if (f.size > EMOJI_FILE_MAX) throw new Error(`${f.name} is too big for an emoji: 256 KB at most.`);
        const name = emojiNameFrom(f.name, taken);
        const picture = await readPicture(f);
        await addEmoji(c.id, name, { path: null, data: picture.data, name: picture.name, mime: picture.mime, width: null, height: null });
        taken.push(name);
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <p className="flex-1 text-[12.5px] text-faint">
          {c.emoji.length} of 100. PNG, GIF or WebP, 256 KB at most; a square picture looks best.
        </p>
        <input ref={input} type="file" accept={EMOJI_TYPES.join(",")} multiple hidden onChange={(e) => void upload(e.target.files)} />
        <Button variant="primary" disabled={busy || full} onClick={() => input.current?.click()}>
          <Upload /> {busy ? "Uploading…" : "Upload emoji"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-[13px] text-danger">
          {error}
        </p>
      )}
      {c.emoji.length ? (
        <ul className="rounded-2xl border border-line bg-surface px-2 py-1">
          {c.emoji.map((e) => (
            <EmojiLine
              key={e.id}
              community={c}
              emoji={e}
              onRemove={() => {
                if (confirm(`Remove :${e.name}:? Messages that used it show its name instead.`))
                  void removeEmoji(c.id, e.id).catch((err) => setError(errorMessage(err)));
              }}
            />
          ))}
        </ul>
      ) : (
        <p className="py-6 text-center text-[13px] text-faint">No emoji yet. Upload a picture to make the first.</p>
      )}
    </div>
  );
}

function EmojiLine({ community: c, emoji: e, onRemove }: { community: Community; emoji: CommunityEmoji; onRemove: () => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(e.name);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const next = name.trim().toLowerCase();
    if (next === e.name) return setEditing(false);
    if (!validEmojiName(next)) return setError("2 to 32 lowercase letters, digits or _.");
    if (c.emoji.some((x) => x.name === next)) return setError(`:${next}: is taken.`);
    try {
      await useCommunities.getState().renameEmoji(c.id, e.id, next);
      setEditing(false);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <li className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-hover/60">
      <img src={api.attachmentUrl("emoji", e.file)} alt="" className="size-8 shrink-0 object-contain" />
      {editing ? (
        <form
          className="flex min-w-0 flex-1 flex-col gap-1"
          onSubmit={(ev) => {
            ev.preventDefault();
            void save();
          }}
        >
          <Input
            autoFocus
            value={name}
            aria-label={`New name for :${e.name}:`}
            onChange={(ev) => setName(ev.target.value)}
            onKeyDown={(ev) => {
              if (ev.key === "Escape") {
                ev.preventDefault();
                ev.stopPropagation();
                setEditing(false);
                setName(e.name);
                setError(null);
              }
            }}
            onBlur={() => void save()}
            className="h-8 font-mono text-[13px]"
          />
          {error && <span className="text-[12px] text-danger">{error}</span>}
        </form>
      ) : (
        <span className="min-w-0 flex-1 truncate font-mono text-[13.5px] text-fg">:{e.name}:</span>
      )}
      {!editing && (
        <>
          <button
            type="button"
            aria-label={`Rename :${e.name}:`}
            data-tooltip="Rename"
            onClick={() => setEditing(true)}
            className="flex size-8 items-center justify-center rounded-lg text-faint hover:bg-hover hover:text-fg"
          >
            <Pencil className="size-4" />
          </button>
          <button
            type="button"
            aria-label={`Remove :${e.name}:`}
            data-tooltip="Remove"
            onClick={onRemove}
            className="flex size-8 items-center justify-center rounded-lg text-faint hover:bg-danger/10 hover:text-danger"
          >
            <Trash2 className="size-4" />
          </button>
        </>
      )}
    </li>
  );
}
