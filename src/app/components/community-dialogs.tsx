/**
 * Dialogs for a community: invite people, its settings, its notification
 * settings, and adding a channel. In the browser preview, invites are sample
 * links and channels are added to the sample.
 */
import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Check, ChevronRight, Copy, Flag, Hash, Search, Server, ShieldCheck, Trash2, Volume2 } from "@selfchat/ui/icons";
import { useQueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { AnimatePresence, motion } from "motion/react";
import { Avatar, Button, Checkbox, Dialog, Field, Input, Select, Spinner, Switch, Textarea, cn, collapse } from "@selfchat/ui";
import { ConfirmDialog } from "./confirm-dialog";
import { PrivacyNote } from "./community-setup";
import { LIVE, may, useCommunities, type Community } from "../core/communities";
import { MemberRolesDialog, PermissionsDialog, RoleDialog, RolesDialog, myRolesText } from "./community-roles";
import { ReportDialog, ReportsDialog } from "./community-reports";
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
  | "removeMember"
  | "banMember"
  | "roles"
  | "role"
  | "memberRoles"
  | "permissions"
  | "report"
  | "reports";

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
  show: (kind, communityId, target = null) => set({ kind, communityId, target }),
  hide: () => set({ kind: null }),
}));

/** Mount once, in the app's layout. */
export function CommunityDialogs() {
  const { kind, communityId, target, hide, show } = useCommunityDialog();
  const navigate = useNavigate();
  const { deleteChannel, deleteCategory, removeMember } = useCommunities.getState();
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
      <SettingsDialog open={kind === "settings"} onClose={hide} community={c} />
      <NotificationsDialog open={kind === "notifications"} onClose={hide} community={c} />
      <AddChannelDialog open={kind === "addChannel"} onClose={hide} community={c} categoryId={target} />
      <AddCategoryDialog open={kind === "addCategory"} onClose={hide} community={c} />
      <ChannelSettingsDialog
        open={kind === "channelSettings"}
        onClose={hide}
        community={c}
        channelId={target}
        onDelete={() => target && show("deleteChannel", c.id, target)}
      />
      <RenameCategoryDialog open={kind === "renameCategory"} onClose={hide} community={c} categoryId={target} />
      <RolesDialog open={kind === "roles"} onClose={hide} community={c} onOpenRole={(id) => show("role", c.id, id)} />
      <RoleDialog open={kind === "role"} onClose={hide} community={c} roleId={target} onBack={() => show("roles", c.id)} />
      <MemberRolesDialog open={kind === "memberRoles"} onClose={hide} community={c} memberId={target} />
      <PermissionsDialog open={kind === "permissions"} onClose={hide} community={c} placeId={target} />
      <ReportDialog open={kind === "report"} onClose={hide} community={c} target={target} />
      <ReportsDialog open={kind === "reports"} onClose={hide} community={c} onRemove={(id) => show("removeMember", c.id, id)} />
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
      <ConfirmDialog
        open={kind === "deleteCategory"}
        onClose={hide}
        title="Delete category"
        description={`${(target && c.categories.find((k) => k.id === target)?.name) || "The category"} goes; its channels move above the categories, with their messages.`}
        action="Delete category"
        danger
        onConfirm={() => (target ? deleteCategory(c.id, target) : undefined)}
      />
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

function InviteDialog({ open, onClose, community }: { open: boolean; onClose: () => void; community: Community }) {
  const sample = `selfchat://community/${community.id}?server=${community.address}`;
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
    const limits = { maxUses: maxUses(uses), expiresAt: expiresAt(expires, Date.now()) };
    if (!LIVE) {
      setInvite({ code: "sample", link: sample, uses: 0, by: "", ...limits });
      return;
    }
    api
      .createCommunityInvite(community.id, limits.maxUses, limits.expiresAt)
      .then((i) => !cancelled && setInvite(i))
      .catch((e) => !cancelled && setError(errorMessage(e)));
    return () => {
      cancelled = true;
    };
  }, [open, community.id, expires, uses, sample]);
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

/** The community's invites that still work, each with when it stops and Turn off. */
function InvitesList({ community }: { community: Community }) {
  const [invites, setInvites] = useState<CommunityInviteView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!LIVE) {
      const now = Math.floor(Date.now() / 1000);
      setInvites([
        { code: "a", link: "", uses: 3, maxUses: 10, expiresAt: now + 3 * 86400, by: community.me },
        { code: "b", link: "", uses: 12, maxUses: null, expiresAt: null, by: community.members.find((m) => m.id !== community.me)?.id ?? community.me },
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
  const name = (identity: string) => {
    if (identity === community.me || identity === myIdentity) return "you";
    return community.members.find((x) => x.id === identity)?.name ?? "someone who left";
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
      <h3 className="text-[12px] tracking-wide text-muted uppercase">Invites</h3>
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
        <ul className="rounded-2xl border border-line bg-surface px-4">
          <AnimatePresence initial={false}>
            {invites.map((i) => (
              <motion.li key={i.code} {...collapse} className="overflow-hidden border-b border-line last:border-b-0">
                <div className="flex items-center gap-3 py-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">Made by {name(i.by)}</span>
                    <span className="block text-[12.5px] text-faint">
                      {usesText(i)} · {i.expiresAt === null ? "Never expires" : `Expires ${whenText(i.expiresAt, Date.now())}`}
                    </span>
                  </span>
                  <Button size="sm" variant="danger" disabled={busy === i.code} onClick={() => void turnOff(i.code)}>
                    {busy === i.code && <Spinner />}
                    Turn off
                  </Button>
                </div>
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
      )}
    </div>
  );
}

function SettingsDialog({ open, onClose, community }: { open: boolean; onClose: () => void; community: Community }) {
  const owner = may(community, "manageCommunity");
  const show = useCommunityDialog((s) => s.show);
  const updateCommunity = useCommunities((s) => s.updateCommunity);
  const [name, setName] = useState(community.name);
  const [description, setDescription] = useState(community.description ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setName(community.name);
      setDescription(community.description ?? "");
      setError(null);
    }
    // Only when it opens: a live update mustn't wipe what you're typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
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
    <Dialog open={open} onClose={onClose} title="Community settings" description={`How ${community.name} is set up.`}>
      <form
        className="flex flex-col gap-3"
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
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} readOnly={!owner} maxLength={1024} rows={2} aria-label="Description" />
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
        <AddressRow community={community} />
        <div className="rounded-2xl border border-line bg-surface px-2 py-1">
          <SettingsLink
            icon={<ShieldCheck />}
            title="Roles"
            detail={`Yours: ${myRolesText(community)}`}
            onClick={() => show("roles", community.id)}
          />
          {may(community, "manageMessages") && (
            <SettingsLink icon={<Flag />} title="Reports" detail="Messages and people members reported." onClick={() => show("reports", community.id)} />
          )}
        </div>
        <PrivacyNote />
        {open && <InvitesList community={community} />}
        <p className="text-[13px] text-faint">Changing the picture comes in a later update.</p>
      </form>
    </Dialog>
  );
}

/** A row in settings that opens another dialog. */
function SettingsLink({ icon, title, detail, onClick }: { icon: React.ReactNode; title: string; detail: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-hover [&>svg]:size-4">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-surface-2 text-muted [&_svg]:size-4">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{title}</span>
        <span className="block truncate text-[12.5px] text-faint">{detail}</span>
      </span>
      <ChevronRight className="text-faint" />
    </button>
  );
}

/** A channel's name and topic, for owners and moderators, and deleting it. */
function ChannelSettingsDialog({
  open,
  onClose,
  community,
  channelId,
  onDelete,
}: {
  open: boolean;
  onClose: () => void;
  community: Community;
  channelId: string | null;
  onDelete: () => void;
}) {
  const channel = channelId ? community.channels[channelId] : undefined;
  const updateChannel = useCommunities((s) => s.updateChannel);
  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [limit, setLimit] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open && channel) {
      setName(channel.name);
      setTopic(channel.topic ?? "");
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
  const changed = cleanName !== channel.name || topic.trim() !== (channel.topic ?? "") || limitChanged;
  const save = async () => {
    if (!cleanName || !changed || busy) return;
    setBusy(true);
    setError(null);
    try {
      await updateChannel(community.id, channel.id, {
        name: cleanName !== channel.name ? cleanName : undefined,
        topic: topic.trim() !== (channel.topic ?? "") ? topic.trim() : undefined,
        voiceLimit: limitChanged ? limitNumber : undefined,
      });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title={text ? "Channel settings" : "Voice channel settings"} description={`What ${text ? "#" : ""}${channel.name} is called and what it's for.`}>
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
        <div className="mt-1 flex items-center justify-between gap-2">
          <Button type="button" variant="danger" onClick={onDelete}>
            <Trash2 />
            Delete channel
          </Button>
          <Button type="submit" variant="primary" disabled={!cleanName || !changed || busy}>
            {busy && <Spinner />}
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The highest limit a voice channel can have (the protocol's `limits::VOICE_LIMIT`). */
const VOICE_LIMIT = 99;

function RenameCategoryDialog({ open, onClose, community, categoryId }: { open: boolean; onClose: () => void; community: Community; categoryId: string | null }) {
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
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="Rename category" description={`A new name for ${category.name}.`}>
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
    </Dialog>
  );
}

function NotificationsDialog({ open, onClose, community }: { open: boolean; onClose: () => void; community: Community }) {
  const setMuted = useCommunities((s) => s.setMuted);
  return (
    <Dialog open={open} onClose={onClose} title="Notification settings" description={`What ${community.name} may bring to your attention.`}>
      <div className="rounded-2xl border border-line bg-surface px-4">
        <div className="flex items-center gap-3 py-3">
          <span className="min-w-0 flex-1">
            <span className="block font-medium">Mute this community</span>
            <span className="block text-[12.5px] text-faint">No notifications and no unread dot. Mentions still show a number.</span>
          </span>
          <Switch checked={community.muted} onCheckedChange={(on) => setMuted(community.id, on)} label="Mute this community" />
        </div>
      </div>
    </Dialog>
  );
}

function AddChannelDialog({ open, onClose, community, categoryId }: { open: boolean; onClose: () => void; community: Community; categoryId: string | null }) {
  const addChannel = useCommunities((s) => s.addChannel);
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"text" | "voice">("text");
  const [category, setCategory] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setName("");
      setKind("text");
      setCategory(categoryId ?? "");
      setError(null);
    }
  }, [open, categoryId]);
  const clean = name.trim();
  const submit = async () => {
    if (!clean || busy) return;
    setBusy(true);
    setError(null);
    try {
      const id = await addChannel(community.id, { name: kind === "text" ? clean.toLowerCase().replace(/\s+/g, "-") : clean, kind, categoryId: category || null });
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
            options={[{ value: "", label: "No category" }, ...community.categories.map((k) => ({ value: k.id, label: k.name }))]}
          />
        </Field>
        {error && (
          <p role="alert" className="text-[13px] text-danger">
            {error}
          </p>
        )}
        <div className="mt-1 flex justify-end">
          <Button type="submit" variant="primary" disabled={!clean || busy}>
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
