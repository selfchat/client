import { communitySettingsHash, isCommunityEditor } from "../lib/community-settings";
import { CommunityEditor } from "./community-editor";
/**
 * Dialogs for a community: invite people, its settings, its notification
 * settings, and adding a channel. In the browser preview, invites are sample
 * links and channels are added to the sample.
 */
import { useEffect, useState } from "react";
import { rolesBelowMe } from "../core/communities";
import { permissionsFor, privateChannelRules } from "../lib/permissions";
import { useCommunityPrefs } from "../lib/community-prefs";
import { useNavigate } from "@tanstack/react-router";
import { Check, Copy, Hash, Search, Server, Volume2 } from "@selfchat/ui/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { AnimatePresence, motion } from "motion/react";
import { Avatar, Button, Checkbox, Dialog, Field, Input, Select, Spinner, Switch, Textarea, cn, collapse, toast } from "@selfchat/ui";
import { ConfirmDialog } from "./confirm-dialog";
import { PrivacyNote } from "./community-setup";
import { LIVE, canManageChannels, isBelowMe, may, meIn, useCommunities, type Community } from "../core/communities";
import { MemberRolesEditor, PermissionsEditor, RoleEditor, myRolesText } from "./community-roles";
import { ReportDialog } from "./community-reports";
import { CommunityPictures } from "./community-pictures";
import { ServerVersion } from "./server-version";
import { api, errorMessage } from "../core/api";
import type { CommunityInviteView } from "../core/bindings";
import { qk, useChats, useProfile } from "../core/queries";
import {
  DEFAULT_EXPIRES,
  DEFAULT_MAX_USES,
  EXPIRES_CHOICES,
  MAX_USES_CHOICES,
  expiresAt,
  inviteSummary,
  maxUses,
  usesText,
  whenText,
  type ExpiresChoice,
  type MaxUsesChoice,
} from "../lib/invite-limits";
import { settingsHeading, settingsList } from "./settings-window";

type Kind =
  | "invite"
  | "settings"
  | "notifications"
  | "addChannel"
  | "addCategory"
  | "channelSettings"
  | "deleteChannel"
  | "renameCategory"
  | "deleteCategory"
  | "deleteCommunity"
  | "removeMember"
  | "banMember"
  | "roles"
  | "role"
  | "memberRoles"
  | "permissions"
  | "report"
  | "reports";

/** The sections of the community settings pages (community-settings.tsx). */
export type SettingsSection = "overview" | "channels" | "emoji" | "members" | "roles" | "invites" | "bans" | "reports" | "log";

interface DialogState {
  kind: Kind | null;
  communityId: string | null;
  /** What the dialog is about: the category a new channel starts in, or the channel or category to change. */
  target: string | null;
  show: (kind: Kind, communityId: string, target?: string | null) => void;
  hide: () => void;
}

export const useCommunityDialog = create<DialogState>((set) => ({
  kind: null,
  communityId: null,
  target: null,
  show: (kind, communityId, target = null) =>
    set({ kind, communityId, target }),
  hide: () => set({ kind: null }),
}));

export function useCommunityAction(): DialogState["show"] {
  const navigate = useNavigate();
  const show = useCommunityDialog((s) => s.show);
  return (kind, id, target) => {
    if (kind === "settings" || kind === "roles" || kind === "reports" || isCommunityEditor(kind)) {
      void navigate({ to: "/settings", hash: communitySettingsHash(id, kind === "settings" ? "overview" : kind, target) });
    } else show(kind, id, target);
  };
}

export function CommunitySettingsEditor({ community, page, target, back }: {
  community: Community;
  page: string;
  target: string | null;
  back: () => void;
}) {
  const member = community.members.find((m) => m.id === target);
  const channel = target && community.channels[target];
  const category = community.categories.some((item) => item.id === target);
  const unavailable =
    (page === "memberRoles" && (!member || !may(community, "manageRoles") || !isBelowMe(community, member))) ||
    (page === "role" && !community.roles.some((role) => role.id === target)) ||
    (page === "channelSettings" && (!channel || !canManageChannels(community))) ||
    (page === "renameCategory" && (!category || !canManageChannels(community))) ||
    (page === "permissions" && ((!channel && !category) || !canManageChannels(community)));
  if (unavailable) return <p role="status">These settings are no longer available.</p>;
  const props = { community, open: true, onClose: back };
  switch (page) {
    case "permissions":
      return (
        <CommunityEditor
          open
          title="Permissions"
          description={`Choose who can do what in this ${channel ? "channel" : "category"}. Changes take effect immediately.${channel ? "" : " Only channels using this category’s permissions change with it."}`}
        >
          <PermissionsEditor key={target} community={community} placeId={target!} />
        </CommunityEditor>
      );
    case "notifications": return <NotificationsEditor {...props} />;
    case "channelSettings": return <ChannelSettingsEditor key={target} {...props} channelId={target} />;
    case "renameCategory": return <CategorySettingsEditor key={target} {...props} categoryId={target} />;
    case "role": return <RoleEditor {...props} roleId={target} onBack={back} />;
    case "memberRoles": return <MemberRolesEditor {...props} memberId={target} />;
  }
}

/** Mount once, in the app's layout. */
export function CommunityDialogs() {
  const { kind, communityId, target, hide } = useCommunityDialog();
  const navigate = useNavigate();
  const { deleteChannel, removeMember } = useCommunities.getState();
  const community = useCommunities((s) => s.communities.find((c) => c.id === communityId));
  // Keep the last community while the dialog fades out.
  const [shown, setShown] = useState<Community | undefined>(community);
  useEffect(() => {
    if (community) setShown(community);
  }, [community]);
  const c = community ?? shown;
  if (!c) return null;
  return (
    <>
      <InviteDialog open={kind === "invite"} onClose={hide} community={c} />
      <AddChannelDialog open={kind === "addChannel"} onClose={hide} community={c} categoryId={target} />
      <AddCategoryDialog open={kind === "addCategory"} onClose={hide} community={c} />
      <ReportDialog open={kind === "report"} onClose={hide} community={c} target={target} />
      <ConfirmDialog
        open={kind === "deleteChannel"}
        onClose={hide}
        title="Delete channel"
        description={`#${(target && c.channels[target]?.name) || "channel"} and all its messages are deleted for everyone in ${c.name}.`}
        action="Delete channel"
        danger
        onConfirm={async () => {
          if (!target) return;
          await deleteChannel(c.id, target);
          void navigate({ to: "/communities/$communityId", params: { communityId: c.id } });
        }}
      />
      <ConfirmDialog
        open={kind === "removeMember"}
        onClose={hide}
        title="Remove from community"
        description={`${(target && c.members.find((m) => m.id === target)?.name) || "They"} can join ${c.name} again only with a new invite.`}
        action="Remove"
        danger
        onConfirm={() => (target ? removeMember(c.id, target, false) : undefined)}
      />
      <ConfirmDialog
        open={kind === "banMember"}
        onClose={hide}
        title="Ban from community"
        description={`${(target && c.members.find((m) => m.id === target)?.name) || "They"} leave ${c.name} and can't join again, even with an invite.`}
        action="Ban"
        danger
        onConfirm={() => (target ? removeMember(c.id, target, true) : undefined)}
      />
      {kind === "deleteCategory" && target && (
        <DeleteCategory key={target} community={c} id={target} onClose={hide} />
      )}
      <DeleteCommunity open={kind === "deleteCommunity"} community={c} onClose={hide} />
    </>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      size="sm"
      aria-label={label}
      onClick={() => {
        void navigator.clipboard?.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? <Check /> : <Copy />}
      {done ? "Copied" : "Copy"}
    </Button>
  );
}

/** Deleting a community: gone for everyone, so its name has to be typed first. */
function DeleteCommunity({ open, community: c, onClose }: { open: boolean; community: Community; onClose: () => void }) {
  const navigate = useNavigate();
  const deleteCommunity = useCommunities((s) => s.deleteCommunity);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setTyped("");
    setError(null);
  }, [open]);
  const matches = typed.trim() === c.name.trim();
  const remove = async () => {
    if (!matches || busy) return;
    setBusy(true);
    setError(null);
    try {
      await deleteCommunity(c.id);
      onClose();
      void navigate({ to: "/communities" });
      toast({ id: `deleted-${c.id}`, text: `${c.name} is deleted.` });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={() => !busy && onClose()}
      title="Delete community"
      description={`${c.name}, its channels, messages and files are deleted for everyone in it. This can't be undone.`}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void remove();
        }}
      >
        <Field label={`Type ${c.name} to delete it`}>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} aria-label="The community's name" data-autofocus />
        </Field>
        {error && (
          <p role="alert" className="text-[13px] text-danger">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" disabled={!matches || busy}>
            {busy && <Spinner />}
            Delete community
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function DeleteCategory({ community, id, onClose }: { community: Community; id: string; onClose: () => void }) {
  const [keep, setKeep] = useState(true);
  const [remove, setRemove] = useState<string[] | null>(null);
  const category = community.categories.find((k) => k.id === id);
  if (!category) return null;
  const following = category.channels.filter((key) => community.channels[key]?.followsCategory);
  const hasRules = following.length > 0 && category.overrides.length > 0;
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title="Delete category"
      description={
        <>
          {remove ? category.name : category.channels.length
            ? `Channels in ${category.name} move above the categories with their messages.`
            : `Delete ${category.name}?`}
          {category.channels.length > 0 && category.channels.every((channel) => may(community, "manageChannels", channel)) && (
            <label className="mt-3 flex items-start gap-2 text-danger">
              <Checkbox checked={!!remove} onCheckedChange={(on) => setRemove(on === true ? [...category.channels] : null)} aria-label="Delete channels and messages" />
              Delete channels and messages
            </label>
          )}
          {remove && <span className="mt-2 block text-danger">This permanently deletes {remove.length} channels and all their messages.</span>}
          {hasRules && !remove && (
            <label className="mt-3 flex items-start gap-2">
              <Checkbox checked={keep} onCheckedChange={(checked) => setKeep(checked === true)} aria-label="Keep category permissions" />
              <span>
                <span className="block font-medium text-fg">Keep category permissions</span>
                {keep ? "Channels that follow this category will keep a copy of its permissions." :
                  "Channels that follow this category will use role permissions. More people may see their messages."}
              </span>
            </label>
          )}
        </>
      }
      action={remove ? "Delete category and channels" : "Delete category"}
      danger
      onConfirm={async () => {
        const store = useCommunities.getState();
        if (remove) return store.deleteCategory(community.id, id, remove);
        if (keep && hasRules) {
          for (const key of following) {
            const current = useCommunities.getState().communities.find((c) => c.id === community.id);
            if (!current?.categories.find((k) => k.id === id)?.channels.includes(key)) {
              throw new Error("The channel list changed. Check the category and try again.");
            }
            await store.followCategory(community.id, key, false);
          }
        }
        const latest = useCommunities.getState().communities.find((c) => c.id === community.id);
        const updated = latest?.categories.find((k) => k.id === id);
        if (!updated || updated.channels.some((key) => !category.channels.includes(key)) ||
          (keep && updated.overrides.length && updated.channels.some((key) => latest?.channels[key]?.followsCategory))) {
          throw new Error("The category changed. Review its channels before deleting it.");
        }
        await store.deleteCategory(community.id, id);
      }}
    />
  );
}

/** Where a community lives, as the detail under its name in settings and on invites. */
function AddressRow({ community }: { community: Community }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-line bg-surface px-3.5 py-3">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-surface-2 text-muted">
        <Server className="size-4" />
      </span>
      {/* The address is often the server's key: long, one word, so it's cut to fit with the whole of it in the tooltip. */}
      <span className="min-w-0 flex-1">
        <span className="block font-medium">Community server</span>
        <span className="block truncate font-mono text-[12px] text-faint" data-tooltip={community.address}>
          {community.address}
        </span>
      </span>
    </div>
  );
}

export async function createInvite(id: string, address: string, expires = DEFAULT_EXPIRES, uses = DEFAULT_MAX_USES): Promise<CommunityInviteView> {
  const limits = { maxUses: maxUses(uses), expiresAt: expiresAt(expires, Date.now()) };
  if (!LIVE) return { code: "sample", link: `selfchat://community/${id}?server=${address}`, uses: 0, by: "", ...limits };
  return api.createCommunityInvite(id, limits.maxUses, limits.expiresAt);
}

function InviteDialog({ open, onClose, community }: { open: boolean; onClose: () => void; community: Community }) {
  const [expires, setExpires] = useState<ExpiresChoice>(DEFAULT_EXPIRES);
  const [uses, setUses] = useState<MaxUsesChoice>(DEFAULT_MAX_USES);
  const [invite, setInvite] = useState<CommunityInviteView | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Each time the dialog opens it starts from the usual choices.
  useEffect(() => {
    if (open) {
      setExpires(DEFAULT_EXPIRES);
      setUses(DEFAULT_MAX_USES);
    }
  }, [open]);
  // A new link when the dialog opens and whenever a choice changes, made by the community server.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setInvite(null);
    setError(null);
    createInvite(community.id, community.address, expires, uses)
      .then((i) => !cancelled && setInvite(i))
      .catch((e) => !cancelled && setError(errorMessage(e)));
    return () => {
      cancelled = true;
    };
  }, [open, community.id, community.address, expires, uses]);
  return (
    <Dialog open={open} onClose={onClose} title="Invite people" description={`Anyone with this link can join ${community.name}.`}>
      <div className="flex flex-col gap-3">
        {invite ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <Input readOnly value={invite.link} aria-label="Invite link" className="font-mono text-[12.5px]" onFocus={(e) => e.currentTarget.select()} />
              <CopyButton text={invite.link} label="Copy invite link" />
            </div>
            <p className="text-[12.5px] text-faint" aria-live="polite">
              {inviteSummary(invite, Date.now())}
            </p>
          </div>
        ) : error ? (
          <p role="alert" className="text-[13px] text-danger">
            {error}
          </p>
        ) : (
          <div className="flex justify-center py-2">
            <Spinner />
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          <Field label="Expires">
            <Select label="Expires" value={expires} onChange={setExpires} options={EXPIRES_CHOICES} />
          </Field>
          <Field label="Max uses">
            <Select label="Max uses" value={uses} onChange={setUses} options={MAX_USES_CHOICES} />
          </Field>
        </div>
        {invite && <SendToFriends link={invite.link} />}
        <AddressRow community={community} />
        {!LIVE && <p className="text-[13px] text-faint">Sample link: in the desktop app, the community server makes a real one.</p>}
      </div>
    </Dialog>
  );
}

/** Pick friends to send the invite to: each gets it in your direct chat with them. */
function SendToFriends({ link }: { link: string }) {
  const chats = useChats().data ?? [];
  const qc = useQueryClient();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const friends = chats
    .filter((c) => c.kind === "direct")
    .map((c) => ({ chat: c.id, person: c.members[0] }))
    .filter((f) => f.person && f.person.name.toLowerCase().includes(query.trim().toLowerCase()));
  // A new link (other choices) starts over.
  useEffect(() => {
    setPicked([]);
    setSent(null);
  }, [link]);
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      for (const chat of picked) await api.sendMessage(chat, link);
      setSent(picked.length);
      setPicked([]);
      void qc.invalidateQueries({ queryKey: qk.chats });
      for (const chat of picked) void qc.invalidateQueries({ queryKey: qk.messages(chat) });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  if (chats.every((c) => c.kind !== "direct")) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="text-[12px] tracking-wide text-muted uppercase">Send to friends</h3>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search your friends" aria-label="Search your friends" className="pl-9" />
      </div>
      <ul className="max-h-48 overflow-y-auto rounded-2xl border border-line bg-surface px-2 py-1">
        {friends.length === 0 ? (
          <li className="px-2 py-2.5 text-[13px] text-faint">No friends by that name.</li>
        ) : (
          friends.map(({ chat, person }) => (
            <li key={chat}>
              <label className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-hover">
                <Avatar name={person!.name} color={person!.color} src={person!.avatar} size="sm" />
                <span className="min-w-0 flex-1 truncate">{person!.name}</span>
                <Checkbox
                  checked={picked.includes(chat)}
                  onCheckedChange={(on) => setPicked((p) => (on ? [...p, chat] : p.filter((x) => x !== chat)))}
                  aria-label={`Send to ${person!.name}`}
                />
              </label>
            </li>
          ))
        )}
      </ul>
      <div className="flex items-center gap-3">
        <span className="flex-1 text-[12.5px] text-faint" aria-live="polite">
          {error ? (
            <span role="alert" className="text-danger">
              {error}
            </span>
          ) : sent !== null ? (
            sent === 1 ? "Sent to 1 friend." : `Sent to ${sent} friends.`
          ) : null}
        </span>
        <Button variant="primary" size="sm" disabled={picked.length === 0 || busy} onClick={() => void send()}>
          {busy && <Spinner />}
          {picked.length > 1 ? `Send to ${picked.length}` : "Send"}
        </Button>
      </div>
    </div>
  );
}

/** Who made it, its code, uses, expiry and Turn off. */
const INVITE_COLUMNS = "grid grid-cols-[minmax(0,1.4fr)_minmax(0,1.2fr)_72px_minmax(0,1fr)_84px] items-center gap-3 @max-[480px]:grid-cols-[minmax(0,1fr)_auto]";

/** Every invite that still works, who made it, its uses and expiry, and Turn off. */
export function InvitesList({ community }: { community: Community }) {
  const [invites, setInvites] = useState<CommunityInviteView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!LIVE) {
      const now = Math.floor(Date.now() / 1000);
      setInvites([
        { code: "k7Qm2xVd", link: "", uses: 3, maxUses: 10, expiresAt: now + 3 * 86400, by: community.me },
        { code: "p9Rt4bHs", link: "", uses: 12, maxUses: null, expiresAt: null, by: community.members.find((m) => m.id !== community.me)?.id ?? community.me },
      ]);
      return;
    }
    api
      .communityInvites(community.id)
      .then((list) => !cancelled && setInvites(list))
      .catch((e) => !cancelled && setError(errorMessage(e)));
    return () => {
      cancelled = true;
    };
  }, [community.id, community.me, community.members]);
  const myIdentity = useProfile()?.identityId;
  const person = (identity: string) => community.members.find((x) => x.id === (identity === myIdentity ? community.me : identity));
  const name = (identity: string) => {
    if (identity === community.me || identity === myIdentity) return "You";
    return person(identity)?.name ?? "Someone who left";
  };
  const turnOff = async (code: string) => {
    setBusy(code);
    setError(null);
    try {
      if (LIVE) await api.revokeCommunityInvite(community.id, code);
      setInvites((list) => list?.filter((i) => i.code !== code) ?? null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="flex flex-col gap-1.5">
      {error && (
        <p role="alert" className="text-[13px] text-danger">
          {error}
        </p>
      )}
      {invites === null ? (
        !error && (
          <div className="flex justify-center py-2">
            <Spinner />
          </div>
        )
      ) : invites.length === 0 ? (
        <p className="text-[13px] text-faint">No invite links work right now.</p>
      ) : (
        <div role="table" aria-label="Invite links" className="@container">
          <div role="row" className={cn(INVITE_COLUMNS, "pb-2.5 text-[13px] font-medium @max-[480px]:hidden")}>
            <span role="columnheader">Made by</span>
            <span role="columnheader">Code</span>
            <span role="columnheader">Uses</span>
            <span role="columnheader">Expires</span>
            <span />
          </div>
          <AnimatePresence initial={false}>
            {invites.map((i) => {
              const by = person(i.by);
              return (
                <motion.div role="row" key={i.code} {...collapse} className="overflow-hidden border-t border-line">
                  <div className={cn(INVITE_COLUMNS, "py-3 text-[13.5px]")}>
                    <span role="cell" className="flex min-w-0 items-center gap-2.5">
                      <Avatar name={by?.name ?? "?"} color={by?.color ?? "#888888"} size="sm" />
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{name(i.by)}</span>
                        <span className="block truncate text-[12px] text-faint @min-[480px]:hidden">
                          {usesText(i)} · {i.expiresAt === null ? "Never expires" : `Expires ${whenText(i.expiresAt, Date.now())}`}
                        </span>
                      </span>
                    </span>
                    <span role="cell" className="truncate font-mono text-[12.5px] text-muted @max-[480px]:hidden" data-tooltip={i.code}>
                      {i.code}
                    </span>
                    <span role="cell" className="text-muted @max-[480px]:hidden">
                      {i.maxUses === null ? i.uses : `${i.uses} of ${i.maxUses}`}
                    </span>
                    <span role="cell" className="truncate text-muted @max-[480px]:hidden">
                      {i.expiresAt === null ? "Never" : whenText(i.expiresAt, Date.now())}
                    </span>
                    <span role="cell" className="flex justify-end">
                      <Button size="sm" variant="danger" disabled={busy === i.code} onClick={() => void turnOff(i.code)}>
                        {busy === i.code && <Spinner />}
                        Turn off
                      </Button>
                    </span>
                  </div>
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      )}
    </div>
  );
}

/** A community's name, description and address, in community settings. Read-only unless you may manage it. */
export function OverviewSection({ community }: { community: Community }) {
  const owner = may(community, "manageCommunity");
  const updateCommunity = useCommunities((s) => s.updateCommunity);
  const show = useCommunityAction();
  const [name, setName] = useState(community.name);
  const [description, setDescription] = useState(community.description ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = name.trim() !== community.name || description.trim() !== (community.description ?? "");
  const save = async () => {
    if (!name.trim() || !changed || busy) return;
    setBusy(true);
    setError(null);
    try {
      await updateCommunity(community.id, {
        name: name.trim() !== community.name ? name.trim() : undefined,
        description: description.trim() !== (community.description ?? "") ? description.trim() : undefined,
      });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Field label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} readOnly={!owner} maxLength={100} aria-label="Community name" />
      </Field>
      {(owner || community.description) && (
        <Field label="Description" hint={owner ? "What the community is for. People see it before they join." : undefined}>
          <Textarea value={description} onChange={(e) => setDescription(e.target.value)} readOnly={!owner} maxLength={1024} rows={3} aria-label="Description" />
        </Field>
      )}
      {error && (
        <p role="alert" className="text-[13px] text-danger">
          {error}
        </p>
      )}
      {owner && (
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={!name.trim() || !changed || busy}>
            {busy && <Spinner />}
            Save
          </Button>
        </div>
      )}
      {owner && community.serverCan.pictures && <CommunityPictures community={community} />}
      <h3 className={cn(settingsHeading, "mt-5")}>About this server</h3>
      <dl className={cn(settingsList, "-mt-2")}>
        <div className="border-b border-line py-3.5">
          <dt className="font-medium">Community server</dt>
          {/* The address is often the server's key: long, one word, so it's cut to fit with the whole of it in the tooltip. */}
          <dd className="mt-0.5 truncate font-mono text-[12px] text-faint" data-tooltip={community.address}>
            {community.address}
          </dd>
        </div>
        {may(community, "seeServerVersion") && <CommunityServerVersion community={community} />}
        <div className="py-3.5">
          <dt className="font-medium">Your roles</dt>
          <dd className="mt-0.5 text-[13px] text-faint">{myRolesText(community)}</dd>
        </div>
      </dl>
      <PrivacyNote />
      {meIn(community)?.owner && community.serverCan.deleteCommunity && (
        <div className="mt-5 flex items-center gap-4 border-t border-line pt-5">
          <span className="min-w-0 flex-1">
            <span className="block font-medium">Delete community</span>
            <span className="block text-[12.5px] text-faint">Deletes it for everyone, with its channels, messages and files.</span>
          </span>
          <Button variant="danger" onClick={() => show("deleteCommunity", community.id)}>
            Delete community
          </Button>
        </div>
      )}
    </form>
  );
}

/** The version the community's server runs, for people who may see it. */
function CommunityServerVersion({ community }: { community: Community }) {
  const status = useQuery({
    queryKey: ["community-server-status", community.id],
    queryFn: () => api.communityServerStatus(community.id),
    staleTime: 10 * 60_000,
    retry: false,
  });
  return (
    <div className="border-b border-line py-3.5">
      <dt className="font-medium">Server version</dt>
      <dd className="mt-0.5 text-[13px] text-faint">
        {status.isPending ? (
          "Checking…"
        ) : !status.data ? (
          "Couldn't reach the server to ask."
        ) : (
          <ServerVersion status={status.data} update="Whoever runs this server can update it." guide="communities/create-a-community#update-the-server" />
        )}
      </dd>
    </div>
  );
}

function ChannelSettingsEditor({
  open,
  community,
  channelId,
}: {
  open: boolean;
  community: Community;
  channelId: string | null;
}) {
  const channel = channelId ? community.channels[channelId] : undefined;
  const updateChannel = useCommunities((s) => s.updateChannel);
  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [limit, setLimit] = useState("");
  const [slow, setSlow] = useState(0);
  const [quality, setQuality] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open && channel) {
      setName(channel.name);
      setTopic(channel.topic ?? "");
      setSlow(channel.slowModeSeconds ?? 0);
      setQuality(channel.voiceKbps ?? 0);
      setLimit(channel.voiceLimit ? String(channel.voiceLimit) : "");
      setError(null);
    }
    // Only when it opens, so a live update doesn't wipe what you're typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, channelId]);
  if (!channel) return null;
  const text = channel.kind === "text";
  const cleanName = text ? name.trim().toLowerCase().replace(/\s+/g, "-") : name.trim();
  // A voice channel's most people at once: empty or 0 for any number.
  const limitNumber = Math.min(VOICE_LIMIT, Math.max(0, Math.floor(Number(limit) || 0)));
  const limitChanged = !text && limitNumber !== (channel.voiceLimit ?? 0);
  const slowChanged = text && slow !== (channel.slowModeSeconds ?? 0);
  const qualityChanged = !text && quality !== (channel.voiceKbps ?? 0);
  const changed = qualityChanged || slowChanged || cleanName !== channel.name || topic.trim() !== (channel.topic ?? "") || limitChanged;
  const save = async () => {
    if (!cleanName || !changed || busy) return;
    setBusy(true);
    setError(null);
    try {
      await updateChannel(community.id, channel.id, {
        name: cleanName !== channel.name ? cleanName : undefined,
        topic: topic.trim() !== (channel.topic ?? "") ? topic.trim() : undefined,
        voiceLimit: limitChanged ? limitNumber : undefined,
        slowModeSeconds: slowChanged ? slow : undefined,
        voiceKbps: qualityChanged ? quality : undefined,
      });
      setName(cleanName);
      toast({ id: "saved", text: "Saved" });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <CommunityEditor open={open} title="Overview" description={`What ${text ? "#" : ""}${channel.name} is called and what it's for.`}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} data-autofocus />
        </Field>
        <Field label="Topic" hint="Shown at the top of the channel.">
          <Textarea value={topic} onChange={(e) => setTopic(e.target.value)} maxLength={1024} rows={2} placeholder="What people talk about here" />
        </Field>
        {text && (
          <Field label="Slow mode" hint="Time between messages from the same person. People who can manage messages are exempt.">
            <Select label="Slow mode" value={String(slow)} onChange={(value) => setSlow(Number(value))}
              options={[0, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600, 21600].map((seconds) => ({
                value: String(seconds), label: seconds === 0 ? "Off" : seconds < 60 ? `${seconds} seconds` :
                  seconds < 3600 ? (seconds === 60 ? "1 minute" : `${seconds / 60} minutes`) : seconds === 3600 ? "1 hour" : "6 hours",
              }))} />
          </Field>
        )}
        {!text && (
          <Field label="Sound quality" hint="Fixed rates need an excellent direct connection.">
            <Select label="Sound quality" value={String(quality)} onChange={(value) => setQuality(Number(value))}
              options={[...new Set([0, 32, 64, 96, 128, 192, 256, 320, 400, 510, channel.voiceKbps ?? 0])].sort((a, b) => a - b)
                .map((kbps) => ({ value: String(kbps), label: kbps ? `${kbps} kbps` : "Automatic" }))} />
          </Field>
        )}
        {!text && (
          <Field label="Most people at once" hint={`Up to ${VOICE_LIMIT}, or leave it empty for any number. People who may move others can still join when it's full.`}>
            <Input type="number" inputMode="numeric" min={0} max={VOICE_LIMIT} value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="Any number" />
          </Field>
        )}
        {error && (
          <p role="alert" className="text-[13px] text-danger">
            {error}
          </p>
        )}
        <div className="mt-1 flex justify-end">
          <Button type="submit" variant="primary" disabled={!cleanName || !changed || busy}>
            {busy && <Spinner />}
            Save
          </Button>
        </div>
      </form>
    </CommunityEditor>
  );
}

/** The highest limit a voice channel can have (the protocol's `limits::VOICE_LIMIT`). */
const VOICE_LIMIT = 99;

function CategorySettingsEditor({ open, community, categoryId }: { open: boolean; community: Community; categoryId: string | null }) {
  const category = community.categories.find((k) => k.id === categoryId);
  const renameCategory = useCommunities((s) => s.renameCategory);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open && category) {
      setName(category.name);
      setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, categoryId]);
  if (!category) return null;
  const clean = name.trim();
  const submit = async () => {
    if (!clean || clean === category.name || busy) return;
    setBusy(true);
    setError(null);
    try {
      await renameCategory(community.id, category.id, clean);
      toast({ id: "saved", text: "Saved" });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <CommunityEditor open={open} title="Overview" description={`What ${category.name} is called.`}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} data-autofocus />
        </Field>
        {error && (
          <p role="alert" className="text-[13px] text-danger">
            {error}
          </p>
        )}
        <div className="mt-1 flex justify-end">
          <Button type="submit" variant="primary" disabled={!clean || clean === category.name || busy}>
            {busy && <Spinner />}
            Rename
          </Button>
        </div>
      </form>
    </CommunityEditor>
  );
}

function NotificationsEditor({ open, onClose, community }: { open: boolean; onClose: () => void; community: Community }) {
  const setMuted = useCommunities((s) => s.setMuted);
  const mode = useCommunityPrefs((s) => s.prefs[community.id]?.notifications ?? "all");
  const setPrefs = useCommunityPrefs((s) => s.set);
  return (
    <CommunityEditor open={open} onClose={onClose} title="Notification settings" description={`What ${community.name} may bring to your attention.`}>
      <div className={settingsList}>
        <Field label="Notify me about" className="border-b border-line py-3">
          <Select label="Notify me about" value={mode} onChange={(notifications) => setPrefs(community.id, { notifications })}
            options={[{ value: "all", label: "All messages" }, { value: "mentions", label: "Only mentions" }, { value: "nothing", label: "Nothing" }]} />
        </Field>
        <div className="flex items-center gap-3 py-3">
          <span className="min-w-0 flex-1">
            <span className="block font-medium">Mute this community</span>
            <span className="block text-[12.5px] text-faint">No notifications and no unread dot. Mentions still show a number.</span>
          </span>
          <Switch checked={community.muted} onCheckedChange={(on) => setMuted(community.id, on)} label="Mute this community" />
        </div>
      </div>
    </CommunityEditor>
  );
}

function AddChannelDialog({ open, onClose, community, categoryId }: { open: boolean; onClose: () => void; community: Community; categoryId: string | null }) {
  const addChannel = useCommunities((s) => s.addChannel);
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"text" | "voice">("text");
  const [category, setCategory] = useState<string>("");
  const [restricted, setRestricted] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const roles = rolesBelowMe(community);
  const chosen = roles.filter((r) => selected.includes(r.id)).map((r) => r.id);
  const overrides = restricted ? privateChannelRules(chosen) : [];
  const parent = community.categories.find((k) => k.id === category);
  const allowed = category ? !!parent && may(community, "manageChannels", category) : may(community, "manageChannels");
  const visible = open ? community.members.filter((m) => permissionsFor(
    { identity: m.id, roles: m.roles, owner: !!m.owner }, community.roles,
    { kind: "channel", followsCategory: !restricted, overrides, category: parent?.overrides ?? null },
  ).has("viewChannel")).length : 0;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setName("");
      setKind("text");
      setCategory(categoryId ?? "");
      setRestricted(false);
      setSelected([]);
      setError(null);
    }
  }, [open, categoryId]);
  const clean = name.trim();
  const submit = async () => {
    if (!clean || busy || !allowed || (restricted && !chosen.length)) return;
    setBusy(true);
    setError(null);
    try {
      const id = await addChannel(community.id, { name: kind === "text" ? clean.toLowerCase().replace(/\s+/g, "-") : clean, kind, categoryId: category || null, roles: restricted ? chosen : undefined });
      onClose();
      void navigate({ to: "/communities/$communityId/$channelId", params: { communityId: community.id, channelId: id } });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="Add a channel" description={`A new place to talk in ${community.name}.`}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === "text" ? "new-channel" : "Quiet corner"} maxLength={40} data-autofocus />
        </Field>
        <div role="radiogroup" aria-label="Type" className="grid grid-cols-2 gap-2">
          {(
            [
              ["text", "Channel", "Messages and files", <Hash key="t" />],
              ["voice", "Voice channel", "Talk out loud", <Volume2 key="v" />],
            ] as const
          ).map(([value, title, detail, icon]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={kind === value}
              onClick={() => setKind(value)}
              className={cn(
                "flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors [&_svg]:size-4",
                kind === value ? "border-volt/60 bg-volt-soft" : "border-line bg-surface hover:border-line-strong",
              )}
            >
              <span className="text-muted">{icon}</span>
              <span>
                <span className="block text-[13.5px] font-medium">{title}</span>
                <span className="block text-[12px] text-faint">{detail}</span>
              </span>
            </button>
          ))}
        </div>
        <Field label="Category">
          <Select
            label="Category"
            value={category}
            onChange={setCategory}
            options={[{ value: "", label: "No category" }, ...community.categories.filter((k) => may(community, "manageChannels", k.id)).map((k) => ({ value: k.id, label: k.name }))]}
          />
        </Field>
        {roles.length > 0 && (
          <div className="rounded-xl border border-line bg-surface p-3">
            <label className="flex items-center justify-between gap-2 font-medium">
              Private channel
              <Switch checked={restricted} onCheckedChange={setRestricted} label="Private channel" />
            </label>
            {restricted && (
              <fieldset className="mt-2 max-h-40 overflow-y-auto">
                <legend className="text-[13px] text-muted">Choose who can see this channel. Owners and people who manage the community always have access.</legend>
                {roles.map((r) => (
                  <label key={r.id} className="flex items-center gap-2 py-1.5">
                    <Checkbox checked={chosen.includes(r.id)} aria-label={r.name} onCheckedChange={(on) =>
                      setSelected((ids) => on === true ? [...ids, r.id] : ids.filter((id) => id !== r.id))} />
                    {r.name}
                  </label>
                ))}
              </fieldset>
            )}
          </div>
        )}
        <p className="text-[13px] text-muted" role="status">
          {allowed ? (
            <>
              {restricted ? "Uses its own permissions." : parent ? `Same permissions as ${parent.name}.` : "Uses the community’s role permissions."}{" "}
              {visible === community.members.length ? "Everyone can see this channel." : `${visible} of ${community.members.length} people can see this channel.`}
            </>
          ) : "Choose a category where you can add channels."}
        </p>
        {error && (
          <p role="alert" className="text-[13px] text-danger">
            {error}
          </p>
        )}
        <div className="mt-1 flex justify-end">
          <Button type="submit" variant="primary" disabled={!allowed || !clean || busy || (restricted && !chosen.length)}>
            {busy && <Spinner />}
            Add channel
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function AddCategoryDialog({ open, onClose, community }: { open: boolean; onClose: () => void; community: Community }) {
  const addCategory = useCommunities((s) => s.addCategory);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setName("");
      setError(null);
    }
  }, [open]);
  const clean = name.trim();
  const submit = async () => {
    if (!clean || busy) return;
    setBusy(true);
    setError(null);
    try {
      await addCategory(community.id, clean);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="Add a category" description={`A heading that groups channels in ${community.name}.`}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Events" maxLength={40} data-autofocus />
        </Field>
        {error && (
          <p role="alert" className="text-[13px] text-danger">
            {error}
          </p>
        )}
        <div className="mt-1 flex justify-end">
          <Button type="submit" variant="primary" disabled={!clean || busy}>
            {busy && <Spinner />}
            Add category
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
