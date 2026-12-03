/**
 * Dialogs for a community: invite people, its settings, its notification
 * settings, and adding a channel. In the browser preview, invites are sample
 * links and channels are added to the sample.
 */
import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Check, Copy, Hash, Server, Volume2 } from "@selfchat/ui/icons";
import { create } from "zustand";
import { Button, Dialog, Field, Input, Select, Spinner, Switch, cn } from "@selfchat/ui";
import { LIVE, roleOf, useCommunities, type Community } from "../core/communities";
import { api, errorMessage } from "../core/api";

type Kind = "invite" | "settings" | "notifications" | "addChannel" | "addCategory";

interface DialogState {
  kind: Kind | null;
  communityId: string | null;
  /** For adding a channel: the category it starts in. */
  categoryId: string | null;
  show: (kind: Kind, communityId: string, categoryId?: string | null) => void;
  hide: () => void;
}

export const useCommunityDialog = create<DialogState>((set) => ({
  kind: null,
  communityId: null,
  categoryId: null,
  show: (kind, communityId, categoryId = null) => set({ kind, communityId, categoryId }),
  hide: () => set({ kind: null }),
}));

/** Mount once, in the communities layout. */
export function CommunityDialogs() {
  const { kind, communityId, categoryId, hide } = useCommunityDialog();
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
      <AddChannelDialog open={kind === "addChannel"} onClose={hide} community={c} categoryId={categoryId} />
      <AddCategoryDialog open={kind === "addCategory"} onClose={hide} community={c} />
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
  const [link, setLink] = useState<string | null>(LIVE ? null : sample);
  const [error, setError] = useState<string | null>(null);
  // A new link each time the dialog opens, made by the community server.
  useEffect(() => {
    if (!open || !LIVE) return;
    let cancelled = false;
    setLink(null);
    setError(null);
    api
      .createCommunityInvite(community.id, null, null)
      .then((i) => !cancelled && setLink(i.link))
      .catch((e) => !cancelled && setError(errorMessage(e)));
    return () => {
      cancelled = true;
    };
  }, [open, community.id]);
  return (
    <Dialog open={open} onClose={onClose} title="Invite people" description={`Anyone with this link can join ${community.name}.`}>
      <div className="flex flex-col gap-3">
        {link ? (
          <div className="flex items-center gap-2">
            <Input readOnly value={link} aria-label="Invite link" className="font-mono text-[12.5px]" onFocus={(e) => e.currentTarget.select()} />
            <CopyButton text={link} label="Copy invite link" />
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
        <AddressRow community={community} />
        {!LIVE && <p className="text-[13px] text-faint">Sample link: in the desktop app, the community server makes a real one.</p>}
      </div>
    </Dialog>
  );
}

function SettingsDialog({ open, onClose, community }: { open: boolean; onClose: () => void; community: Community }) {
  const me = community.members.find((m) => m.id === community.me);
  const role = me && roleOf(community, me);
  return (
    <Dialog open={open} onClose={onClose} title="Community settings" description={`How ${community.name} is set up.`}>
      <div className="flex flex-col gap-3">
        <Field label="Name">
          <Input value={community.name} readOnly aria-label="Community name" />
        </Field>
        <AddressRow community={community} />
        <div className="rounded-xl border border-line bg-surface px-3.5 py-3 text-[13.5px]">
          <span className="text-muted">Your role: </span>
          <span className="font-medium">{role?.name.replace(/s$/, "") ?? "Member"}</span>
        </div>
        <p className="text-[13px] text-faint">Changing the name, picture and roles comes in a later update.</p>
      </div>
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
