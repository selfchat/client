/**
 * Dialogs for a community: invite people, its settings, its notification
 * settings, and adding a room. Settings and invites are placeholders until
 * communities run on a community server; adding a room works on the sample.
 */
import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Check, Copy, Hash, Server, Volume2 } from "lucide-react";
import { create } from "zustand";
import { Button, Dialog, Field, Input, Select, Switch, cn } from "@selfchat/ui";
import { roleOf, useCommunities, type Community } from "../core/communities";

type Kind = "invite" | "settings" | "notifications" | "addRoom";

interface DialogState {
  kind: Kind | null;
  communityId: string | null;
  /** For adding a room: the category it starts in. */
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
      <AddRoomDialog open={kind === "addRoom"} onClose={hide} community={c} categoryId={categoryId} />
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
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{community.address}</span>
        <span className="block text-[12.5px] text-faint">The community server where its messages are stored.</span>
      </span>
    </div>
  );
}

function InviteDialog({ open, onClose, community }: { open: boolean; onClose: () => void; community: Community }) {
  const link = `selfchat://community/${community.id}?server=${community.address}`;
  return (
    <Dialog open={open} onClose={onClose} title="Invite people" description={`Anyone with this link can join ${community.name}.`}>
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <Input readOnly value={link} aria-label="Invite link" className="font-mono text-[12.5px]" onFocus={(e) => e.currentTarget.select()} />
          <CopyButton text={link} label="Copy invite link" />
        </div>
        <AddressRow community={community} />
        <p className="text-[13px] text-faint">Sample link: invites work once communities run on a community server.</p>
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
        <p className="text-[13px] text-faint">Sample only: roles, rooms and the community's picture are edited here once communities are ready.</p>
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

function AddRoomDialog({ open, onClose, community, categoryId }: { open: boolean; onClose: () => void; community: Community; categoryId: string | null }) {
  const addRoom = useCommunities((s) => s.addRoom);
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"text" | "voice">("text");
  const [category, setCategory] = useState<string>("");
  useEffect(() => {
    if (open) {
      setName("");
      setKind("text");
      setCategory(categoryId ?? "");
    }
  }, [open, categoryId]);
  const clean = name.trim();
  const submit = () => {
    if (!clean) return;
    const id = addRoom(community.id, { name: kind === "text" ? clean.toLowerCase().replace(/\s+/g, "-") : clean, kind, categoryId: category || null });
    onClose();
    void navigate({ to: "/communities/$communityId/$roomId", params: { communityId: community.id, roomId: id } });
  };
  return (
    <Dialog open={open} onClose={onClose} title="Add a room" description={`A new place to talk in ${community.name}.`}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === "text" ? "new-room" : "Quiet corner"} maxLength={40} data-autofocus />
        </Field>
        <div role="radiogroup" aria-label="Type" className="grid grid-cols-2 gap-2">
          {(
            [
              ["text", "Room", "Messages and files", <Hash key="t" />],
              ["voice", "Voice room", "Talk out loud", <Volume2 key="v" />],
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
        <div className="mt-1 flex justify-end">
          <Button type="submit" variant="primary" disabled={!clean}>
            Add room
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
