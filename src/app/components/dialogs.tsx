import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { QRCodeSVG } from "qrcode.react";
import {
  ArrowRight,
  Check,
  Copy,
  Laptop,
  MessageCircle,
  Moon,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Sun,
  UserPlus,
  Users,
} from "lucide-react";
import { Avatar, Button, Dialog, Field, Input, Kbd, cn } from "@selfchat/ui";
import { errorMessage } from "../core/api";
import {
  useAddFriend,
  useAppState,
  useChats,
  useConfirmRecoverySaved,
  useFriendLink,
  useRecoveryWords,
  useUpdateSettings,
} from "../core/queries";
import { useUi } from "../core/ui-store";
import { ConfirmWords, SaveWordsActions, WordsGrid } from "./recovery";
import { AddPeopleDialog, NewGroupDialog } from "./group-dialogs";

export function Dialogs() {
  const dialog = useUi((s) => s.dialog);
  const close = useUi((s) => s.close);
  const open = useUi((s) => s.open);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (useUi.getState().dialog === "launcher") close();
        else open("launcher");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);

  return (
    <>
      <AddFriendDialog open={dialog === "addFriend"} onClose={close} />
      <NewGroupDialog open={dialog === "newGroup"} onClose={close} />
      <AddPeopleDialog open={dialog === "addPeople"} onClose={close} />
      <CreateSpaceDialog open={dialog === "createSpace"} onClose={close} />
      <Launcher open={dialog === "launcher"} onClose={close} />
      <RecoveryDialog open={dialog === "recovery"} onClose={close} />
    </>
  );
}

function AddFriendDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const link = useFriendLink();
  const add = useAddFriend();
  const navigate = useNavigate();
  const [paste, setPaste] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) {
      setPaste("");
      setCopied(false);
      add.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const submit = async () => {
    try {
      const chat = await add.mutateAsync(paste);
      onClose();
      await navigate({ to: "/direct/$chatId", params: { chatId: chat.id } });
    } catch {
      // Shown below the field.
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add a friend"
      description="Swap links or QR codes. Keys are exchanged and your chat opens."
      className="max-w-lg"
    >
      <div className="flex gap-5">
        <div className="rounded-xl bg-white p-2.5">
          {link.data ? (
            <QRCodeSVG value={link.data.full} size={132} level="M" bgColor="#ffffff" fgColor="#141514" />
          ) : (
            <div className="size-[132px]" />
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <span className="text-[13px] font-medium text-muted">Your link</span>
          <code
            data-selectable
            className="rounded-lg border border-line bg-surface px-2.5 py-2 font-mono text-[11.5px] break-all text-muted"
          >
            {link.data?.short ?? "…"}
          </code>
          <Button
            className="w-fit"
            disabled={!link.data}
            onClick={async () => {
              // The copied link adds a connection hint so a first message
              // arrives in about a second.
              await navigator.clipboard.writeText(link.data!.full);
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            }}
          >
            {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy link"}
          </Button>
        </div>
      </div>

      <form
        className="mt-6 flex flex-col gap-3 border-t border-line pt-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (paste.trim()) void submit();
        }}
      >
        <Field label="Got a friend's link?" error={add.error ? errorMessage(add.error) : undefined}>
          <div className="flex gap-2">
            <Input
              placeholder="Paste it here"
              className="font-mono text-[13px]"
              value={paste}
              onChange={(e) => setPaste(e.target.value)}
            />
            <Button variant="primary" type="submit" disabled={!paste.trim() || add.isPending}>
              <UserPlus /> Add
            </Button>
          </div>
        </Field>
      </form>
    </Dialog>
  );
}

function CreateSpaceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const options = [
    { icon: <Laptop />, title: "Run it on this PC", detail: "Good for trying things out" },
    { icon: <Server />, title: "My own server or VPS", detail: "One command with a copy button" },
    { icon: <Users />, title: "A friend's server", detail: "Ask them for an invite link" },
  ];
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Create a space"
      description="Spaces need a computer that stays on. Set one up in about 10 minutes, or join a friend's space."
    >
      <div className="flex flex-col gap-2">
        {options.map((o) => (
          <div
            key={o.title}
            className="flex items-center gap-3 rounded-xl border border-line px-3.5 py-3 opacity-60"
          >
            <span className="text-muted [&_svg]:size-4.5">{o.icon}</span>
            <span className="flex-1">
              <span className="block font-medium">{o.title}</span>
              <span className="block text-[12.5px] text-faint">{o.detail}</span>
            </span>
          </div>
        ))}
      </div>
      <p className="mt-4 text-[13px] text-faint">
        Spaces arrive in the next phase, after private messages and calls are solid.
      </p>
    </Dialog>
  );
}

function RecoveryDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const words = useRecoveryWords(open);
  const confirm = useConfirmRecoverySaved();
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    if (!open) setChecking(false);
  }, [open]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      className="max-w-2xl"
      title={checking ? "Check your words" : "Save your recovery words"}
      description={
        checking
          ? "Type these three words from your saved list."
          : "These 24 words are your account. Keep them private: anyone who has them can open it."
      }
    >
      {words.data &&
        (checking ? (
          <ConfirmWords
            words={words.data}
            onBack={() => setChecking(false)}
            onConfirmed={async () => {
              await confirm.mutateAsync();
              onClose();
            }}
          />
        ) : (
          <div className="flex flex-col gap-5">
            <WordsGrid words={words.data} />
            <div className="flex items-center justify-between">
              <SaveWordsActions words={words.data} />
              <Button variant="primary" onClick={() => setChecking(true)}>
                I've saved them <ArrowRight />
              </Button>
            </div>
          </div>
        ))}
    </Dialog>
  );
}

interface LauncherItem {
  id: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  run: () => void;
}

/** Ctrl K: jump to any chat or setting. */
function Launcher({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const navigate = useNavigate();
  const chats = useChats().data ?? [];
  const state = useAppState().data;
  const updateSettings = useUpdateSettings();
  const openDialog = useUi((s) => s.open);

  useEffect(() => {
    if (open) {
      setQ("");
      setActive(0);
    }
  }, [open]);

  const items = useMemo<LauncherItem[]>(() => {
    const go = (fn: () => void) => () => {
      onClose();
      fn();
    };
    const all: LauncherItem[] = [
      ...chats.map((c) => ({
        id: c.id,
        label: c.title,
        hint: c.kind === "group" ? "Group" : "Direct message",
        icon: c.members[0] ? (
          <Avatar name={c.members[0].name} color={c.members[0].color} src={c.members[0].avatar} size="xs" />
        ) : (
          <MessageCircle />
        ),
        run: go(() => navigate({ to: "/direct/$chatId", params: { chatId: c.id } })),
      })),
      { id: "add", label: "Add a friend", icon: <UserPlus />, run: () => openDialog("addFriend") },
      { id: "group", label: "New group", icon: <Users />, run: () => openDialog("newGroup") },
      { id: "space", label: "Create a space", icon: <Users />, run: () => openDialog("createSpace") },
      { id: "settings", label: "Settings", icon: <Settings />, run: go(() => navigate({ to: "/settings" })) },
      {
        id: "check",
        label: "Connection check",
        icon: <ShieldCheck />,
        run: go(() => navigate({ to: "/settings", hash: "connection" })),
      },
      {
        id: "theme",
        label: state?.settings.theme === "paper" ? "Switch to Graphite" : "Switch to Paper",
        icon: state?.settings.theme === "paper" ? <Moon /> : <Sun />,
        run: go(() =>
          state &&
          updateSettings.mutate({ ...state.settings, theme: state.settings.theme === "paper" ? "graphite" : "paper" }),
        ),
      },
    ];
    const needle = q.trim().toLowerCase();
    return needle ? all.filter((i) => i.label.toLowerCase().includes(needle)) : all;
  }, [chats, q, state, navigate, onClose, openDialog, updateSettings]);

  const clamped = Math.min(active, Math.max(items.length - 1, 0));

  return (
    <Dialog open={open} onClose={onClose} className="max-w-lg p-0">
      <div className="flex items-center gap-2 border-b border-line pr-12 pl-4">
        <Search className="size-4 text-faint" />
        <input
          autoFocus
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, items.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === "Enter") {
              items[clamped]?.run();
            }
          }}
          placeholder="Jump to a chat or setting"
          className="h-13 flex-1 bg-transparent text-[15px] text-fg outline-none placeholder:text-faint"
        />
      </div>
      <ul className="max-h-80 overflow-y-auto p-2" role="listbox">
        {items.length === 0 && <li className="px-3 py-6 text-center text-faint">Nothing matches “{q}”</li>}
        {items.map((item, i) => (
          <li key={item.id} role="option" aria-selected={i === clamped}>
            <button
              type="button"
              onMouseMove={() => setActive(i)}
              onClick={item.run}
              className={cn(
                "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left",
                i === clamped ? "bg-surface-2 text-fg" : "text-muted",
              )}
            >
              <span className="flex size-5 items-center justify-center [&_svg]:size-4">{item.icon}</span>
              <span className="flex-1 truncate">{item.label}</span>
              {item.hint && <span className="text-[12px] text-faint">{item.hint}</span>}
            </button>
          </li>
        ))}
      </ul>
      <div className="flex gap-3 border-t border-line px-4 py-2 text-[12px] text-faint">
        <span className="flex items-center gap-1">
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd> to move
        </span>
        <span className="flex items-center gap-1">
          <Kbd>Enter</Kbd> to open
        </span>
        <span className="flex items-center gap-1">
          <Kbd>Esc</Kbd> to close
        </span>
      </div>
    </Dialog>
  );
}
