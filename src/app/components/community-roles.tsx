import { CommunityEditor } from "./community-editor";
/**
 * Roles in a community: the list (Community settings › Roles), one role's
 * name, colour and permissions, the roles one person has, and what roles
 * and people may do in one channel or category. You only see and change
 * what your own roles allow: roles below your own, and permissions you
 * have yourself.
 */
import { useEffect, useState } from "react";
import { Reorder, useDragControls } from "motion/react";
import { ArrowDown, ArrowUp, GripVertical, MoreHorizontal, Pencil, Plus, Search, Trash2, UserRound, X } from "@selfchat/ui/icons";
import { useContextMenu, type MenuItem } from "./people";
import { Button, Checkbox, Field, Input, Select, Spinner, Switch, cn } from "@selfchat/ui";
import { ConfirmDialog } from "./confirm-dialog";
import {
  isBelowMe,
  type Member,
  ROLE_COLORS,
  meIn,
  may,
  rolesBelowMe,
  serverRoles,
  useCommunities,
  type Community,
  type Role,
  type RoleColor,
} from "../core/communities";
import { errorMessage } from "../core/api";
import { menuAtButton, type MenuPoint } from "../lib/menu-point";
import {
  EVERYONE,
  PERMISSION_GROUPS,
  PERMISSION_TEXT,
  PER_CHANNEL,
  choiceIn,
  sameTarget,
  withChoice,
  type Choice,
  type OverrideTarget,
  type Permission,
  type PermissionOverride,
} from "../lib/permissions";

/** Role colours as dots. Spelled out so the styles are generated. */
export const ROLE_DOT: Record<RoleColor, string> = {
  volt: "bg-role-volt",
  aqua: "bg-role-aqua",
  sky: "bg-role-sky",
  lilac: "bg-role-lilac",
  rose: "bg-role-rose",
  amber: "bg-role-amber",
};

const COLOR_NAME: Record<RoleColor, string> = { volt: "Volt", aqua: "Aqua", sky: "Sky", lilac: "Lilac", rose: "Rose", amber: "Amber" };

function Dot({ color, small = false }: { color: RoleColor | null; small?: boolean }) {
  return <span aria-hidden className={cn(small ? "size-2.5" : "size-3", "shrink-0 rounded-full", color ? ROLE_DOT[color] : "border border-line-strong")} />;
}

function Problem({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p role="alert" className="text-[13px] text-danger">
      {text}
    </p>
  );
}

/** Runs a change, showing what went wrong. */
function useChange() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, setError };
}

// The list -----------------------------------------------------------------

/** The community's roles in order, highest first: drag the ones below yours to reorder, or open one to change it. */
/**
 * The roles list in community settings: every role with its member count,
 * highest first, a search box, Create role, and "Default permissions" (what
 * everyone may do) at the bottom. Drag the ones below yours to reorder
 * them; each has Edit and a menu.
 */
export function RolesSection({ community, onOpenRole }: { community: Community; onOpenRole: (id: string) => void }) {
  const { createRole, setRoleOrder, deleteRole } = useCommunities.getState();
  const mine = rolesBelowMe(community).map((r) => r.id);
  const fixed = serverRoles(community).filter((r) => !r.everyone && !mine.includes(r.id));
  const [order, setOrder] = useState(mine);
  const [query, setQuery] = useState("");
  const [deleting, setDeleting] = useState<Role | null>(null);
  const change = useChange();
  const manage = may(community, "manageRoles");
  const menu = useContextMenu();
  // Follow the server, except while you're dragging.
  const [dragging, setDragging] = useState(false);
  const key = mine.join(",");
  useEffect(() => {
    if (!dragging) setOrder(key ? key.split(",") : []);
  }, [key, dragging]);
  const save = (next: string[]) => {
    if (next.join(",") === mine.join(",")) return;
    void change.run(() => setRoleOrder(community.id, [...fixed.map((r) => r.id), ...next]));
  };
  const move = (id: string, by: number) => {
    const i = order.indexOf(id);
    const j = i + by;
    if (i < 0 || j < 0 || j >= order.length) return;
    const next = [...order];
    [next[i], next[j]] = [next[j]!, next[i]!];
    setOrder(next);
    save(next);
  };
  const role = (id: string) => community.roles.find((r) => r.id === id);
  const count = (id: string) => community.members.filter((m) => m.roles.includes(id)).length;
  const everyone = community.roles.find((r) => r.everyone);
  const create = () =>
    void change.run(async () => {
      const id = await createRole(community.id, { name: "New role", color: null, permissions: [] });
      onOpenRole(id);
    });
  const q = query.trim().toLowerCase();
  const matches = (r: Role) => !q || r.name.toLowerCase().includes(q);
  /** A role's menu: edit, and for the ones below yours, move and delete. */
  const openMenu = (e: MenuPoint, r: Role) => {
    const at = order.indexOf(r.id);
    const items: MenuItem[] = [{ label: manage && at >= 0 ? "Edit role" : "View role", icon: <Pencil />, run: () => onOpenRole(r.id) }];
    if (manage && at >= 0) {
      items.push(
        { label: "Move up", icon: <ArrowUp />, disabled: at === 0, run: () => move(r.id, -1) },
        { label: "Move down", icon: <ArrowDown />, disabled: at === order.length - 1, run: () => move(r.id, 1) },
        { label: "Delete role", icon: <Trash2 />, danger: true, run: () => setDeleting(r) },
      );
    }
    menu.open(e, items);
  };
  const row = (r: Role, extra: { detail?: string; grip?: boolean } = {}) => ({
    role: r,
    count: r.everyone ? community.members.length : count(r.id),
    onOpen: () => onOpenRole(r.id),
    onMenu: (e: MenuPoint) => openMenu(e, r),
    editable: manage && (r.everyone || order.includes(r.id)),
    ...extra,
  });
  const searching = !!q;
  return (
    <div className="flex flex-col gap-3">
      {menu.menu}
      <div className="flex items-center gap-2">
        <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-[10px] border border-line bg-surface px-3 focus-within:border-line-strong">
          <Search className="size-3.5 shrink-0 text-faint" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search roles"
            aria-label="Search roles"
            className="min-w-0 flex-1 bg-transparent text-[13.5px] text-fg outline-none placeholder:text-faint"
          />
        </label>
        {manage && (
          <Button variant="primary" disabled={change.busy} onClick={create}>
            {change.busy ? <Spinner /> : <Plus />}
            Create role
          </Button>
        )}
      </div>
      {everyone && !searching && (
        <ul className="rounded-2xl border border-line bg-surface px-2 py-1">
          <RoleRow {...row(everyone, { detail: "What every member may do" })} title="Default permissions" />
        </ul>
      )}
      <ul className="rounded-2xl border border-line bg-surface px-2 py-1">
        {fixed.filter(matches).map((r) => (
          <RoleRow key={r.id} {...row(r)} />
        ))}
        {searching ? (
          order.map(role).filter((r): r is Role => !!r && matches(r)).map((r) => <RoleRow key={r.id} {...row(r)} />)
        ) : (
          <Reorder.Group as="div" axis="y" values={order} onReorder={setOrder} className="flex flex-col">
            {order.map((id) => {
              const r = role(id);
              return r ? (
                <DraggableRole
                  key={id}
                  row={row(r)}
                  onMove={(by) => move(id, by)}
                  onDragStart={() => setDragging(true)}
                  onDragEnd={() => {
                    setDragging(false);
                    save(order);
                  }}
                />
              ) : null;
            })}
          </Reorder.Group>
        )}
        {searching && ![...fixed, ...order.map(role)].some((r) => r && matches(r)) && (
          <li className="px-2 py-3 text-[13px] text-faint">No roles match “{query.trim()}”.</li>
        )}
      </ul>
      <Problem text={change.error} />
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title="Delete role"
        description={`${deleting?.name ?? "The role"} goes, and ${deleting && count(deleting.id) === 1 ? "the 1 person" : `the ${deleting ? count(deleting.id) : 0} people`} with it lose what it allowed.`}
        action="Delete role"
        danger
        onConfirm={() => (deleting ? deleteRole(community.id, deleting.id) : undefined)}
      />
    </div>
  );
}

interface RowProps {
  role: Role;
  count: number;
  onOpen: () => void;
  onMenu: (e: MenuPoint) => void;
  editable: boolean;
  detail?: string;
  title?: string;
}

function RoleRow({ role, count, onOpen, onMenu, editable, detail, title, grip }: RowProps & { grip?: React.ReactNode }) {
  return (
    <li className="flex list-none items-center gap-1" onContextMenu={onMenu}>
      {grip ?? <span className="w-7 shrink-0" />}
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-hover">
        <Dot color={role.color} />
        <span className="min-w-0 flex-1 truncate font-medium">{title ?? role.name}</span>
        <span className="flex items-center gap-1 text-[12.5px] text-faint">
          {!detail && <UserRound className="size-3.5" />}
          {detail ?? count}
        </span>
      </button>
      <Button size="sm" variant="ghost" onClick={onOpen}>
        {editable ? "Edit" : "View"}
      </Button>
      <button
        type="button"
        aria-label={`More for ${title ?? role.name}`}
        data-tooltip="More"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          onMenu(menuAtButton(e, r.left, r.bottom + 4));
        }}
        className="flex size-8 shrink-0 items-center justify-center rounded-lg text-faint hover:bg-hover hover:text-fg"
      >
        <MoreHorizontal className="size-4" />
      </button>
    </li>
  );
}

function DraggableRole({
  row,
  onMove,
  onDragStart,
  onDragEnd,
}: {
  row: RowProps;
  onMove: (by: number) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const controls = useDragControls();
  return (
    <Reorder.Item as="div" value={row.role.id} dragListener={false} dragControls={controls} onDragStart={onDragStart} onDragEnd={onDragEnd} className="relative rounded-lg bg-surface">
      <RoleRow
        {...row}
        grip={
          <button
            type="button"
            aria-label={`Move ${row.role.name}`}
            data-tooltip="Drag, or use the arrow keys"
            className="flex size-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-faint hover:bg-hover active:cursor-grabbing"
            onPointerDown={(e) => controls.start(e)}
            onKeyDown={(e) => {
              if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                e.preventDefault();
                onMove(e.key === "ArrowUp" ? -1 : 1);
              }
            }}
          >
            <GripVertical className="size-4" />
          </button>
        }
      />
    </Reorder.Item>
  );
}

// One role -----------------------------------------------------------------

/** A role's name, colour, whether it's listed apart, and its permissions. Read-only unless it's below yours. */
export function RoleEditor({ open, onClose, community, roleId, onBack }: { open: boolean; onClose: () => void; community: Community; roleId: string | null; onBack: () => void }) {
  const role = community.roles.find((r) => r.id === roleId);
  const { updateRole, deleteRole } = useCommunities.getState();
  const [name, setName] = useState("");
  const [color, setColor] = useState<RoleColor | null>(null);
  const [listed, setListed] = useState(false);
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [deleting, setDeleting] = useState(false);
  const change = useChange();
  useEffect(() => {
    if (open && role) {
      setName(role.name);
      setColor(role.color);
      setListed(role.listed);
      setPermissions(role.permissions);
      change.setError(null);
    }
    // Only when it opens or the role changes, so a live update doesn't wipe your changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, roleId]);
  if (!role) return null;
  const everyone = !!role.everyone;
  const editable = may(community, "manageRoles") && (everyone || rolesBelowMe(community).some((r) => r.id === role.id));
  const mine = new Set(community.can);
  const changed =
    name.trim() !== role.name ||
    color !== role.color ||
    listed !== role.listed ||
    [...permissions].sort().join() !== [...role.permissions].sort().join();
  const save = () =>
    void change.run(async () => {
      await updateRole(community.id, role.id, {
        name: !everyone && name.trim() !== role.name ? name.trim() : undefined,
        color: !everyone && color !== role.color ? color : undefined,
        listed: !everyone && listed !== role.listed ? listed : undefined,
        permissions,
      });
      onBack();
    });
  const toggle = (p: Permission, on: boolean) => setPermissions((list) => (on ? [...list, p] : list.filter((x) => x !== p)));
  return (
    <>
      <CommunityEditor
        open={open && !deleting}
        onClose={onClose}
        title={everyone ? "everyone" : role.name}
        description={everyone ? "What every member may do, whatever their other roles." : editable ? "Its name, colour and what it lets people do." : "Only people with a higher role can change it."}
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (editable && changed && name.trim()) save();
          }}
        >
          {!everyone && (
            <>
              <Field label="Name">
                <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} readOnly={!editable} aria-label="Role name" />
              </Field>
              <div role="radiogroup" aria-label="Colour" className="flex flex-wrap items-center gap-2">
                {[null, ...ROLE_COLORS].map((c) => (
                  <button
                    key={c ?? "none"}
                    type="button"
                    role="radio"
                    aria-checked={color === c}
                    aria-label={c ? COLOR_NAME[c] : "No colour"}
                    data-tooltip={c ? COLOR_NAME[c] : "No colour"}
                    disabled={!editable}
                    onClick={() => setColor(c)}
                    className={cn(
                      "flex size-8 items-center justify-center rounded-full border transition-colors",
                      color === c ? "border-volt-text" : "border-transparent hover:border-line-strong",
                    )}
                  >
                    <span className={cn("size-5 rounded-full", c ? ROLE_DOT[c] : "border border-dashed border-line-strong")} />
                  </button>
                ))}
              </div>
              <div className="rounded-2xl border border-line bg-surface px-4">
                <label className="flex items-center gap-3 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">Show separately in the members list</span>
                    <span className="block text-[12.5px] text-faint">People with this role get their own group.</span>
                  </span>
                  <Switch checked={listed} onCheckedChange={setListed} disabled={!editable} label="Show separately in the members list" />
                </label>
              </div>
            </>
          )}
          <h2 className="font-semibold">Permissions</h2>
          {PERMISSION_GROUPS.map((g) => (
            <section key={g.title} aria-label={g.title} className="flex flex-col gap-1.5">
              <h3 className="text-[12px] tracking-wide text-muted uppercase">{g.title}</h3>
              <div className="rounded-2xl border border-line bg-surface px-4">
                {g.permissions.map((p) => {
                  const text = PERMISSION_TEXT[p as Exclude<Permission, "unknown">];
                  const on = permissions.includes(p);
                  // You can take away what you can't do, but never give it.
                  const allowed = editable && (on || mine.has(p));
                  return (
                    <label key={p} className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0">
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">{text.title}</span>
                        <span className="block text-[12.5px] text-faint">{text.detail}</span>
                      </span>
                      <Switch checked={on} onCheckedChange={(v) => toggle(p, v)} disabled={!allowed} label={text.title} />
                    </label>
                  );
                })}
              </div>
            </section>
          ))}
          <Problem text={change.error} />
          <div className="flex items-center justify-between gap-2">
            {editable && !everyone ? (
              <Button type="button" variant="danger" onClick={() => setDeleting(true)}>
                <Trash2 />
                Delete role
              </Button>
            ) : (
              <Button type="button" onClick={onBack}>
                Back to roles
              </Button>
            )}
            {editable && (
              <Button type="submit" variant="primary" disabled={!changed || !name.trim() || change.busy}>
                {change.busy && <Spinner />}
                Save
              </Button>
            )}
          </div>
        </form>
      </CommunityEditor>
      <ConfirmDialog
        open={open && deleting}
        onClose={() => setDeleting(false)}
        title="Delete role"
        description={`Everyone with ${role.name} loses it, and what it let them do.`}
        action="Delete role"
        danger
        onConfirm={async () => {
          await deleteRole(community.id, role.id);
          setDeleting(false);
          onBack();
        }}
      />
    </>
  );
}

/** How many roles a profile card shows before "+3". */
const PILLS = 4;

/**
 * Someone's roles as pills, each with its colour. If you may change them,
 * the ones below yours have a button to take them, and + opens the rest.
 */
export function RolePills({ community, member, onEdit }: { community: Community; member: Member; onEdit: () => void }) {
  const setMemberRoles = useCommunities((s) => s.setMemberRoles);
  const change = useChange();
  const [all, setAll] = useState(false);
  const roles = community.roles.filter((r) => (r.owner ? member.owner : !r.everyone && member.roles.includes(r.id)));
  const edit = may(community, "manageRoles") && isBelowMe(community, member);
  const below = new Set(edit ? rolesBelowMe(community).map((r) => r.id) : []);
  const shown = all ? roles : roles.slice(0, PILLS);
  const pill = "flex h-6 max-w-full items-center gap-1.5 rounded-lg border border-line bg-surface px-2 text-[12px] font-medium";
  return (
    <div>
      <ul aria-label="Roles" className="flex flex-wrap gap-1.5">
        {shown.map((r) => (
          <li key={r.id} className={pill}>
            <Dot color={r.color} small />
            <span className="truncate">{r.name}</span>
            {below.has(r.id) && (
              <button
                type="button"
                aria-label={`Take the role ${r.name}`}
                data-tooltip="Take this role"
                disabled={change.busy}
                onClick={() => void change.run(() => setMemberRoles(community.id, member.id, member.roles.filter((id) => id !== r.id)))}
                className="-mr-1 flex size-4 items-center justify-center rounded text-faint hover:text-fg"
              >
                <X className="size-3" />
              </button>
            )}
          </li>
        ))}
        {roles.length > shown.length && (
          <li>
            <button type="button" aria-label={`Show ${roles.length - shown.length} more roles`} onClick={() => setAll(true)} className={cn(pill, "text-muted hover:text-fg")}>
              +{roles.length - shown.length}
            </button>
          </li>
        )}
        {roles.length === 0 && !edit && <li className={cn(pill, "text-muted")}>Member</li>}
        {edit && (
          <li>
            <button type="button" aria-label="Give a role" data-tooltip="Give a role" onClick={onEdit} className={cn(pill, "text-muted hover:text-fg")}>
              <Plus className="size-3.5" />
              {roles.length === 0 && "Give a role"}
            </button>
          </li>
        )}
      </ul>
      <Problem text={change.error} />
    </div>
  );
}

// One person's roles -------------------------------------------------------

/** Give and take someone's roles: the ones below your own. */
export function MemberRolesEditor({ open, onClose, community, memberId }: { open: boolean; onClose: () => void; community: Community; memberId: string | null }) {
  const member = community.members.find((m) => m.id === memberId);
  const setMemberRoles = useCommunities((s) => s.setMemberRoles);
  const change = useChange();
  useEffect(() => {
    if (open) change.setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  if (!member) return null;
  const below = new Set(rolesBelowMe(community).map((r) => r.id));
  const roles = serverRoles(community).filter((r) => !r.everyone);
  const toggle = (id: string, on: boolean) =>
    void change.run(() => setMemberRoles(community.id, member.id, on ? [...member.roles, id] : member.roles.filter((r) => r !== id)));
  return (
    <CommunityEditor open={open} onClose={onClose} title="Roles" description={`Choose ${member.name}'s roles. You can give and take the ones below yours.`}>
      <div className="flex flex-col gap-3">
        {roles.length === 0 ? (
          <p className="text-[13px] text-faint">This community has no roles yet. Make them in Community settings › Roles.</p>
        ) : (
          <ul className="rounded-2xl border border-line bg-surface px-2 py-1">
            {roles.map((r) => (
              <li key={r.id}>
                <label className={cn("flex items-center gap-3 rounded-lg px-2 py-2", below.has(r.id) ? "cursor-pointer hover:bg-hover" : "opacity-60")}>
                  <Dot color={r.color} />
                  <span className="min-w-0 flex-1 truncate">{r.name}</span>
                  <Checkbox
                    checked={member.roles.includes(r.id)}
                    disabled={!below.has(r.id) || change.busy}
                    onCheckedChange={(on) => toggle(r.id, !!on)}
                    aria-label={r.name}
                  />
                </label>
              </li>
            ))}
          </ul>
        )}
        <Problem text={change.error} />
      </div>
    </CommunityEditor>
  );
}

// Channel and category permissions ----------------------------------------------

const CHOICES: { value: Choice; label: string }[] = [
  { value: "follow", label: "Same as their roles" },
  { value: "allow", label: "Allowed" },
  { value: "deny", label: "Not allowed" },
];

function targetKey(t: OverrideTarget): string {
  return t.kind === "role" ? `role:${t.id}` : `member:${t.identity}`;
}

function targetFrom(key: string): OverrideTarget {
  const [kind, ...rest] = key.split(":");
  const id = rest.join(":");
  return kind === "member" ? { kind: "member", identity: id } : { kind: "role", id };
}

/** What roles and people may do differently in one channel or category. */
export function PermissionsEditor({ community, placeId }: { community: Community; placeId: string }) {
  const { setOverride, followCategory } = useCommunities.getState();
  const channel = placeId ? community.channels[placeId] : undefined;
  const category = placeId ? community.categories.find((k) => k.id === placeId) : undefined;
  const parent = channel ? community.categories.find((k) => k.channels.includes(channel.id)) : undefined;
  const [picked, setPicked] = useState<string>(`role:${EVERYONE}`);
  const change = useChange();
  const [restore, setRestore] = useState<string | null>(null);
  if (!placeId || (!channel && !category)) return null;
  const following = !!channel && channel.followsCategory && !!parent;
  const overrides: PermissionOverride[] = (following ? parent!.overrides : (channel?.overrides ?? category?.overrides)) ?? [];
  const editable = may(community, "manageChannels", placeId);
  const here = new Set((channel ?? category)!.can);
  const below = new Set(rolesBelowMe(community).map((r) => r.id));
  const nameOf = (t: OverrideTarget) =>
    t.kind === "role"
      ? t.id === EVERYONE
        ? "everyone"
        : (community.roles.find((r) => r.id === t.id)?.name ?? "A deleted role")
      : (community.members.find((m) => m.id === t.identity)?.name ?? "Someone who left");
  // Everyone, then whoever already has their own permissions here.
  const targets: OverrideTarget[] = [{ kind: "role", id: EVERYONE }];
  for (const o of overrides) if (!targets.some((t) => sameTarget(t, o.who))) targets.push(o.who);
  const current = targetFrom(picked);
  if (!targets.some((t) => sameTarget(t, current))) targets.push(current);
  const addable = [
    ...serverRoles(community)
      .filter((r) => !r.everyone && !targets.some((t) => t.kind === "role" && t.id === r.id))
      .map((r) => ({ value: `role:${r.id}`, label: r.name })),
    ...community.members
      .filter((m) => m.id !== community.me && !targets.some((t) => t.kind === "member" && t.identity === m.id))
      .map((m) => ({ value: `member:${m.id}`, label: m.name })),
  ];
  const mayChange = (t: OverrideTarget) => editable && (t.kind === "member" || t.id === EVERYONE || below.has(t.id));
  const override = overrides.find((o) => sameTarget(o.who, current)) ?? { who: current, allow: [], deny: [] };
  const set = (p: Permission, choice: Choice) => {
    const next = withChoice(override, p, choice);
    void change.run(() => setOverride(community.id, placeId, current, next.allow ?? [], next.deny ?? []));
  };
  return (
      <section className="flex flex-col gap-4 border-t border-line pt-5">
        <div>
          <h2 data-permissions tabIndex={-1} className="scroll-mt-5 font-semibold">Permissions</h2>
          <p className="text-[13px] text-muted">
            Changes take effect immediately. {category && "Only channels using this category’s permissions change with it."}
          </p>
        </div>
        {channel && parent && (
          <div className="rounded-2xl border border-line bg-surface px-4">
            <label className="flex items-center gap-3 py-3">
              <span className="min-w-0 flex-1">
                <span className="block font-medium">Same as {parent.name}</span>
                <span className="block text-[12.5px] text-faint">
                  {following ? "Uses the category's permissions. Changing one here gives the channel its own." : "This channel has its own permissions."}
                </span>
              </span>
              <Switch
                checked={following}
                disabled={!editable || change.busy}
                onCheckedChange={(on) => {
                  if (on) setRestore(parent.id);
                  else void change.run(() => followCategory(community.id, channel.id, false));
                }}
                label={`Same as ${parent.name}`}
              />
            </label>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Field label="For" className="min-w-0 flex-1">
            <Select
              label="For"
              value={picked}
              onChange={setPicked}
              options={targets.map((t) => ({ value: targetKey(t), label: t.kind === "member" ? `${nameOf(t)} (person)` : nameOf(t) }))}
            />
          </Field>
          {editable && addable.length > 0 && (
            <Field label="Add" className="min-w-0 flex-1">
              <Select label="Add a role or person" value="" onChange={(v) => v && setPicked(v)} options={[{ value: "", label: "A role or person…" }, ...addable]} />
            </Field>
          )}
        </div>
        <div className="rounded-2xl border border-line bg-surface px-4">
          {PERMISSION_GROUPS.flatMap((g) => g.permissions)
            .filter((p) => PER_CHANNEL.has(p))
            .map((p) => {
              const text = PERMISSION_TEXT[p as Exclude<Permission, "unknown">];
              const choice = choiceIn(override, p);
              // Only what you may do here yourself can be allowed or taken away.
              const allowed = mayChange(current) && here.has(p) && !change.busy;
              return (
                <div key={p} className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{text.title}</span>
                    <span className="block text-[12.5px] text-faint">{text.detail}</span>
                  </span>
                  <Select size="sm" label={text.title} value={choice} onChange={(c) => set(p, c)} options={CHOICES} disabled={!allowed} />
                </div>
              );
            })}
        </div>
        {current.kind === "member" && (
          <p className="flex items-center gap-1.5 text-[12.5px] text-faint">
            <UserRound className="size-3.5" />
            For {nameOf(current)} only, over what their roles allow here.
          </p>
        )}
        <Problem text={change.error} />
        {!editable && <p className="text-[13px] text-faint">Only people who can manage this channel can change these.</p>}
        {channel && parent && editable && !following && (
          <ConfirmDialog
            open={restore === parent.id}
            onClose={() => setRestore(null)}
            title="Use category permissions?"
            description={`This replaces the permissions for ${channel.name} with those of ${parent.name} and follows future changes.`}
            action="Use category permissions"
            danger
            onConfirm={() => followCategory(community.id, channel.id, true)}
          />
        )}
      </section>
  );
}

/** Your roles in words, for Community settings: "Owner", or your roles, or "Member". */
export function myRolesText(community: Community): string {
  const me = meIn(community);
  if (!me) return "Member";
  if (me.owner) return "Owner";
  const names = serverRoles(community)
    .filter((r) => !r.everyone && me.roles.includes(r.id))
    .map((r) => r.name);
  return names.length ? names.join(", ") : "Member";
}
