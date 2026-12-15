import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { QRCodeSVG } from "qrcode.react";
import {
  ArrowRight,
  LogIn,
  Check,
  ChevronDown,
  Copy,
  QrCode,
  RefreshCw,
  MessageCircle,
  Moon,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  UserPlus,
  Users,
} from "@selfchat/ui/icons";
import { AnimatePresence, motion } from "motion/react";
import { Avatar, Button, CodeBlocks, CodeInput, Dialog, Field, Input, Kbd, Spinner, codeChars, cn, collapse, formatCode, spring } from "@selfchat/ui";
import { api, errorMessage, type FoundFriend, type FriendCode } from "../core/api";
import {
  useAddFriend,
  useAppState,
  useChats,
  useConfirmRecoverySaved,
  useFriendLink,
  useResetFriendLink,
  useRecoveryWords,
  useUpdateSettings,
} from "../core/queries";
import { useUi } from "../core/ui-store";
import { ConfirmWords, SaveWordsActions, WordsGrid, WordsWarning } from "./recovery";
import { AddPeopleDialog, NewGroupDialog } from "./group-dialogs";
import { ClearHistoryDialog, EndGroupDialog, MuteDialog } from "./chat-actions";
import { WallpaperDialog } from "./wallpaper";
import { snippet, useMessageSearch } from "./search";
import { DocsLink } from "./docs-link";
import { CreateCommunityDialog } from "./community-setup";
import { FindCommunityDialog } from "./community-rail";

export function Dialogs() {
  const dialog = useUi((s) => s.dialog);
  const close = useUi((s) => s.close);
  const open = useUi((s) => s.open);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        // With Shift: find a community; without: Jump to.
        const which = e.shiftKey ? "findCommunity" : "launcher";
        if (useUi.getState().dialog === which) close();
        else open(which);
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
      <CreateCommunityDialog open={dialog === "createCommunity" || dialog === "joinCommunity"} start={dialog === "joinCommunity" ? "join" : "create"} onClose={close} />
      <Launcher open={dialog === "launcher"} onClose={close} />
      <FindCommunityDialog open={dialog === "findCommunity"} onClose={close} />
      <RecoveryDialog open={dialog === "recovery"} onClose={close} />
      <ClearHistoryDialog open={dialog === "clearHistory"} onClose={close} />
      <EndGroupDialog open={dialog === "endGroup"} onClose={close} />
      <MuteDialog open={dialog === "mute"} onClose={close} />
      <WallpaperDialog open={dialog === "wallpaper"} onClose={close} />
    </>
  );
}

/** A touch screen: fields don't take focus by themselves (that opens the keyboard). */
const TOUCH = typeof window !== "undefined" && matchMedia("(pointer: coarse)").matches;

function AddFriendDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const add = useAddFriend();
  const navigate = useNavigate();
  const [input, setInput] = useState("");
  // Typing a code in the boxes, or a link in a text field.
  const [byLink, setByLink] = useState(false);
  const [found, setFound] = useState<FoundFriend | null>(null);
  const [finding, setFinding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The code being looked up: an answer for an older one is dropped.
  const looking = useRef<string | null>(null);

  // A friend link opened from outside the app (see opened-links.tsx).
  const linkOpened = useUi((s) => s.linkOpened);
  useEffect(() => {
    if (!open || !linkOpened) return;
    useUi.getState().setLinkOpened(null);
    setFound(null);
    setError(null);
    setByLink(true);
    setInput(linkOpened);
  }, [open, linkOpened]);

  useEffect(() => {
    if (!open) {
      looking.current = null;
      setInput("");
      setByLink(false);
      setFound(null);
      setError(null);
      add.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const addLink = async (link: string, code?: string) => {
    try {
      const chat = await add.mutateAsync(link);
      // A code works once: nobody else can use it now.
      if (code) void api.useFriendCode(code).catch(() => {});
      onClose();
      await navigate({ to: "/direct/$chatId", params: { chatId: chat.id } });
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const submit = async (value = input) => {
    setError(null);
    if (looksLikeCode(value)) {
      // A code: find whose it is, and show them before adding.
      const code = formatCode(value);
      looking.current = code;
      setFinding(true);
      try {
        const who = await api.findFriendCode(code);
        if (looking.current === code) setFound(who);
      } catch (e) {
        if (looking.current === code) setError(errorMessage(e));
      } finally {
        if (looking.current === code) setFinding(false);
      }
    } else {
      await addLink(value.trim());
    }
  };
  const changed = (value: string) => {
    looking.current = null;
    setFinding(false);
    setInput(value);
    setFound(null);
    setError(null);
  };
  const ready = byLink ? !!input.trim() : codeChars(input).length === 8;

  return (
    <Dialog open={open} onClose={onClose} title="Add a friend" description="Give them your code, or type theirs." className="max-w-lg">
      <DocsLink path="getting-started/add-friends" className="mb-4">
        How adding friends works
      </DocsLink>
      <MyCode />

      <form
        className="mt-5 flex flex-col gap-3 border-t border-line pt-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !found) void submit();
        }}
      >
        <Field label={byLink ? "Their link" : "Their code"} error={error ?? undefined}>
          <div className={cn("flex flex-wrap items-center gap-2", !byLink && "justify-center sm:justify-start")}>
            {byLink ? (
              <Input
                autoFocus
                placeholder="Paste their link"
                className="min-w-0 flex-1 text-[14px]"
                value={input}
                onChange={(e) => changed(e.target.value)}
              />
            ) : (
              <CodeInput
                // Not on a phone: the keyboard would cover your own code.
                autoFocus={!TOUCH}
                label="Their code"
                value={input}
                onChange={changed}
                onComplete={(c) => void submit(c)}
                // A link pasted into the boxes: take it as a link.
                onPasteOther={(text) => {
                  setByLink(true);
                  changed(text);
                }}
              />
            )}
            <Button variant="primary" type="submit" disabled={!ready || finding || add.isPending || !!found}>
              {finding ? <Spinner className="size-4" /> : looksLikeCode(input) ? <Search /> : <UserPlus />}
              {finding ? "Finding…" : looksLikeCode(input) ? "Find" : "Add"}
            </Button>
          </div>
          <button
            type="button"
            className="mt-2 w-fit text-[12.5px] text-muted underline-offset-2 hover:text-fg hover:underline"
            onClick={() => {
              setByLink((b) => !b);
              changed("");
            }}
          >
            {byLink ? "Type a code instead" : "Have a link? Paste it instead"}
          </button>
        </Field>
        <AnimatePresence initial={false}>
          {found && (
            <motion.div {...collapse} className="overflow-hidden">
              {/* The words keep 12rem; on a phone the buttons go under them. */}
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-volt/40 bg-volt-soft px-3.5 py-3">
                <Avatar name={found.name || "?"} color="#8a8f98" />
                <span className="min-w-0 flex-1 basis-48">
                  <span className="block truncate font-medium">{found.name || "Someone"}</span>
                  <span className="block text-[12.5px] text-muted">
                    Is this who you meant? Your safety code with them starts{" "}
                    <span className="font-mono text-fg">{found.safety}</span>: check it's the same on their screen.
                  </span>
                </span>
                <span className="ml-auto flex gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setFound(null)}>
                    Not them
                  </Button>
                  <Button variant="primary" size="sm" disabled={add.isPending} onClick={() => void addLink(found.link, found.code)}>
                    <UserPlus /> Add {found.name ? found.name.split(" ")[0] : ""}
                  </Button>
                </span>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </form>
    </Dialog>
  );
}

/** What someone typed looks like a friend code (8 letters and numbers, or an old 6 digits), not a link. */
function looksLikeCode(input: string) {
  return /^[0-9a-z]{6,8}$/i.test(input.replace(/[\s-]/g, ""));
}

/**
 * Your friend code, big and easy to read out, with your link and QR code as
 * a fallback. The one place they're shown: the Add a friend dialog and
 * Settings › Profile both use it.
 */
export function MyCode() {
  const reset = useResetFriendLink();
  const link = useFriendLink();
  const [code, setCode] = useState<FriendCode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [copied, setCopied] = useState<"code" | "link" | null>(null);
  const [showLink, setShowLink] = useState(false);

  const load = (fresh: boolean) => {
    setError(null);
    api.friendCode(fresh).then(setCode, (e) => setError(errorMessage(e)));
  };
  useEffect(() => load(false), []);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  // Notice when someone adds you with it (it works once).
  useEffect(() => {
    const t = setInterval(() => void api.friendCode(false).then(setCode, () => {}), 5000);
    return () => clearInterval(t);
  }, []);
  // A new code when this one runs out.
  useEffect(() => {
    if (code && !code.used && code.expiresAt <= now) load(true);
  }, [code, now]);

  const copy = async (what: "code" | "link", text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(what);
    setTimeout(() => setCopied(null), 2000);
  };
  const left = code ? Math.max(0, Math.round((code.expiresAt - now) / 1000)) : 0;

  return (
    <div>
      <div className="flex flex-col gap-3 rounded-2xl border border-line bg-surface px-4 py-4 sm:px-5">
        <div className="min-w-0">
          <div className="text-[12.5px] font-medium text-muted">Your code</div>
          <CodeBlocks code={code && !error ? code.code : null} className="mt-1.5" />
          <div className={cn("mt-0.5 text-[12px]", code?.used ? "text-success" : "text-faint")}>
            {error ??
              (code?.used
                ? "Used: someone added you with it. Make a new code for the next person."
                : code
                  ? `Works once, for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`
                  : "Making your code…")}
          </div>
        </div>
        <div className="flex gap-1.5">
          <Button size="sm" disabled={!code || code.used} onClick={() => code && void copy("code", code.code)}>
            {copied === "code" ? <Check /> : <Copy />} {copied === "code" ? "Copied" : "Copy"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => load(true)} data-tooltip="Make a new code. The current one stops working.">
            <RefreshCw /> New code
          </Button>
        </div>
      </div>

      <div className="mt-2.5 rounded-2xl border border-line bg-surface">
      <button
        type="button"
        onClick={() => setShowLink((s) => !s)}
        className="flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left hover:bg-hover"
        aria-expanded={showLink}
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-muted">
          <QrCode className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[13.5px] font-medium text-fg">Share a link or QR code instead</span>
          <span className="block text-[12px] text-faint">For friends who'd rather scan or paste</span>
        </span>
        <motion.span animate={{ rotate: showLink ? 180 : 0 }} transition={spring.snappy} className="flex text-muted">
          <ChevronDown className="size-4" />
        </motion.span>
      </button>
      <AnimatePresence initial={false}>
        {showLink && (
          <motion.div {...collapse} className="overflow-hidden">
            <div className="flex gap-4 border-t border-line px-4 py-4">
              <div className="rounded-xl bg-white p-2">
                {link.data ? (
                  <QRCodeSVG value={link.data.full} size={108} level="M" bgColor="#ffffff" fgColor="#0f1211" />
                ) : (
                  <div className="size-[108px]" />
                )}
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <code
                  data-selectable
                  className="rounded-lg border border-line bg-surface px-2.5 py-2 font-mono text-[11.5px] break-all text-muted"
                >
                  {link.data?.short ?? "…"}
                </code>
                <Button
                  size="sm"
                  className="w-fit"
                  disabled={!link.data}
                  // The copied link adds a connection hint so a first message arrives in about a second.
                  onClick={() => link.data && void copy("link", link.data.full)}
                >
                  {copied === "link" ? <Check /> : <Copy />} {copied === "link" ? "Copied" : "Copy link"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="w-fit"
                  disabled={reset.isPending}
                  data-tooltip="Old links and QR codes stop working for new friend requests. Friends you have stay."
                  onClick={() => {
                    if (confirm("Reset your link? Links and QR codes you shared before stop working for new friend requests. Friends you have stay.")) reset.mutate();
                  }}
                >
                  <RefreshCw /> Reset my link
                </Button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      </div>
    </div>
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
          : "Read this first, then write the words down in order."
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
            <WordsWarning />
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

/** Ctrl K: jump to any chat or setting, or find a message. */
function Launcher({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const navigate = useNavigate();
  // Group invites stay on the Friends page until you join.
  const chats = (useChats().data ?? []).filter((c) => !c.invitedBy);
  const state = useAppState().data;
  const updateSettings = useUpdateSettings();
  const openDialog = useUi((s) => s.open);
  const jumpTo = useUi((s) => s.jumpTo);
  const found = useMessageSearch(open ? q : "").data;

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
      { id: "community", label: "Create a community", icon: <Users />, run: () => openDialog("createCommunity") },
      { id: "join-community", label: "Join a community", icon: <LogIn />, run: () => openDialog("joinCommunity") },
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
    if (!needle) return all;
    // Then messages that match, newest first.
    const messages: LauncherItem[] = (found ?? []).slice(0, 20).map((m) => {
      const chat = chats.find((c) => c.id === m.chatId);
      const who = m.mine ? state?.profile : chat?.members.find((p) => p.identityId === m.authorId);
      return {
        id: `m-${m.id}`,
        label: snippet(m),
        hint: chat?.title,
        icon: <Avatar name={who?.name ?? "?"} color={who?.color ?? "#8a8f98"} src={who?.avatar} size="xs" />,
        run: go(() => {
          jumpTo({ chatId: m.chatId, id: m.id, sentAt: m.sentAt });
          void navigate({ to: "/direct/$chatId", params: { chatId: m.chatId } });
        }),
      };
    });
    return [...all.filter((i) => i.label.toLowerCase().includes(needle)), ...messages];
  }, [chats, q, found, state, navigate, onClose, openDialog, updateSettings, jumpTo]);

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
          placeholder="Jump to a chat, setting or message"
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
