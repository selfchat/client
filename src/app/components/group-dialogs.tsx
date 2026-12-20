import { SettingsField as Field } from "./settings-ui";
import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Check, Search } from "@selfchat/ui/icons";
import { Avatar, Button, Dialog, Input, cn } from "@selfchat/ui";
import { errorMessage, type Contact } from "../core/api";
import { useAddToGroup, useChats, useContacts, useCreateGroup } from "../core/queries";
import { useUi } from "../core/ui-store";

function PeoplePicker({
  contacts,
  picked,
  onToggle,
}: {
  contacts: Contact[];
  picked: string[];
  onToggle: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  if (contacts.length === 0) {
    return <p className="rounded-xl border border-line px-4 py-6 text-center text-muted">Add a friend first.</p>;
  }
  const q = query.trim().toLowerCase();
  const shown = contacts.filter((c) => c.name.toLowerCase().includes(q));
  return (
    <div className="overflow-hidden rounded-xl border border-line">
      <label className="flex h-10 items-center gap-2 border-b border-line px-3">
        <Search className="size-4 shrink-0 text-faint" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search friends"
          aria-label="Search friends"
          className="min-w-0 flex-1 bg-transparent text-fg outline-none placeholder:text-faint"
        />
        {picked.length > 0 && <span className="shrink-0 text-[12px] text-faint">{picked.length} picked</span>}
      </label>
    <ul className="max-h-64 overflow-y-auto p-1">
      {shown.length === 0 && <li className="px-2.5 py-4 text-center text-[13px] text-muted">No friends match that.</li>}
      {shown.map((c) => {
        const on = picked.includes(c.identityId);
        return (
          <li key={c.identityId}>
            <button
              type="button"
              aria-pressed={on}
              onClick={() => onToggle(c.identityId)}
              className={cn("flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left", on ? "bg-volt-soft" : "hover:bg-hover")}
            >
              <Avatar name={c.name} color={c.color} src={c.avatar} size="sm" />
              <span className="flex-1 truncate">{c.name}</span>
              <span
                className={cn(
                  "flex size-5 items-center justify-center rounded-md border",
                  on ? "border-volt bg-volt text-on-volt" : "border-line-strong",
                )}
              >
                {on && <Check className="size-3.5" />}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
    </div>
  );
}

export function NewGroupDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const contacts = useContacts().data ?? [];
  const create = useCreateGroup();
  const navigate = useNavigate();
  const [title, setTitle] = useState("");
  const [picked, setPicked] = useState<string[]>([]);

  useEffect(() => {
    if (!open) {
      setTitle("");
      setPicked([]);
      create.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <Dialog open={open} onClose={onClose} title="New group" description="Everyone in it gets every message, end-to-end encrypted.">
      <form
        className="flex flex-col gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            const chat = await create.mutateAsync({ title, members: picked });
            onClose();
            await navigate({ to: "/direct/$chatId", params: { chatId: chat.id } });
          } catch {
            // Shown below.
          }
        }}
      >
        <Field label="Group name">
          <Input maxLength={80} placeholder="e.g. Braai club" value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium text-muted">Friends</span>
          <PeoplePicker
            contacts={contacts}
            picked={picked}
            onToggle={(id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))}
          />
        </div>
        {create.error && <p className="text-[13px] text-danger">{errorMessage(create.error)}</p>}
        <Button variant="primary" type="submit" disabled={picked.length === 0 || create.isPending}>
          Create group
        </Button>
      </form>
    </Dialog>
  );
}

export function AddPeopleDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const chatId = useUi((s) => s.dialogChatId);
  const chat = useChats().data?.find((c) => c.id === chatId);
  const contacts = (useContacts().data ?? []).filter((c) => !chat?.members.some((m) => m.identityId === c.identityId));
  const add = useAddToGroup();
  const [picked, setPicked] = useState<string[]>([]);

  useEffect(() => {
    if (!open) setPicked([]);
  }, [open]);

  return (
    <Dialog open={open} onClose={onClose} title="Add people" description="They'll see messages sent from now on.">
      <div className="flex flex-col gap-4">
        <PeoplePicker
          contacts={contacts}
          picked={picked}
          onToggle={(id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))}
        />
        {add.error && <p className="text-[13px] text-danger">{errorMessage(add.error)}</p>}
        <Button
          variant="primary"
          disabled={!chatId || picked.length === 0 || add.isPending}
          onClick={async () => {
            for (const identity of picked) await add.mutateAsync({ chatId: chatId!, identity });
            onClose();
          }}
        >
          Add to group
        </Button>
      </div>
    </Dialog>
  );
}
