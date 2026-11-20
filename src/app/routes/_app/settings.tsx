import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatSize } from "../../lib/images";
import { useMemo, useState, type ComponentType, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { createFileRoute, useLocation, useNavigate } from "@tanstack/react-router";
import {
  Activity,
  Archive,
  Ban,
  Camera,
  Check,
  ChevronRight,
  Copy,
  Download,
  HardDrive,
  Inbox,
  Info,
  KeyRound,
  Laptop,
  Monitor,
  Moon,
  Palette,
  Pencil,
  Paperclip,
  Power,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  Smile,
  Smartphone,
  Sun,
  UserRound,
  Users,
  Volume2,
  X,
} from "lucide-react";
import { Avatar, Button, Field, Input, Pane, Textarea, StatusDot, Switch, cn, collapse, fade, popUp, spring, type DotState } from "@selfchat/ui";
import { api, errorMessage, type CheckState, type CustomStatus, type Mailbox, type Settings, type Theme } from "../../core/api";
import {
  qk,
  useAppState,
  useBlocked,
  useConnectionCheck,
  useDevices,
  useFriendLink,
  useAddDevice,
  useNetworkStatus,
  useMailboxes,
  useRemoveDevice,
  useRemoveMailbox,
  useSetAvatar,
  useSetMailbox,
  useRecoveryWords,
  useUpdateProfile,
  useUpdateSettings,
} from "../../core/queries";
import { useUi } from "../../core/ui-store";
import { useUpdates } from "../../core/updates";
import { makeAvatar } from "../../lib/avatar-image";
import { playRaw } from "../../core/sounds";
import { SaveWordsActions, WordsGrid } from "../../components/recovery";
import { usePeopleActions } from "../../components/people";
import { AddServer } from "../../components/mailbox-setup";
import { CustomStatusDialog, statusText } from "../../components/custom-status";
import { QRCodeSVG } from "qrcode.react";
import { HoldForFriends } from "../../components/mailbox-friends";

export const Route = createFileRoute("/_app/settings")({
  component: SettingsScreen,
});

type Page = {
  id: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  /** Extra words people might search for. */
  keywords: string;
  /** The page, or one of its sub-pages (`/settings#id/sub`). */
  body: (sub?: string) => ReactNode;
  /** Sub-pages shown under it in the sidebar. */
  useSubpages?: () => { id: string; label: string; dot?: DotState }[];
};

/** Settings pages, in groups. Links elsewhere open one with `/settings#id`. */
const groups: { label: string; pages: Page[] }[] = [
  {
    label: "You",
    pages: [
      { id: "profile", label: "Profile", icon: UserRound, keywords: "username name picture photo avatar identity key", body: () => <ProfileSection /> },
      { id: "recovery", label: "Recovery words", icon: KeyRound, keywords: "words restore account lost phrase", body: () => <RecoverySection /> },
      { id: "devices", label: "Your devices", icon: Laptop, keywords: "phone laptop computer link add sync", body: () => <DevicesSection /> },
    ],
  },
  {
    label: "Privacy and safety",
    pages: [{ id: "blocked", label: "Blocked people", icon: Ban, keywords: "block unblock spam", body: () => <BlockedSection /> }],
  },
  {
    label: "Messages",
    pages: [
      { id: "sounds", label: "Sounds", icon: Volume2, keywords: "chime volume notification audio", body: () => <SoundsSection /> },
      { id: "media", label: "Files", icon: Paperclip, keywords: "photos pictures images download size", body: () => <MediaSection /> },
    ],
  },
  {
    label: "Mailbox and backups",
    pages: [
      {
        id: "node",
        label: "Mailbox",
        icon: Inbox,
        keywords: "mailbox server offline docker raspberry pi always on pair setup",
        body: (sub) => (sub ? <MailboxDetailsSection id={sub} /> : <MailboxSection />),
        useSubpages: () =>
          (useMailboxes().data ?? []).map((n) => ({ id: n.id, label: mailboxName(n), dot: n.online ? "ok" : "warning" }) as const),
      },
      { id: "backups", label: "Backups", icon: Archive, keywords: "backup export save copy restore", body: () => <BackupsSection /> },
      { id: "connection", label: "Connection check", icon: Activity, keywords: "network internet relay working problem", body: () => <ConnectionSection /> },
    ],
  },
  {
    label: "This device",
    pages: [
      { id: "background", label: "Running in the background", icon: Power, keywords: "tray start login startup minimised away close quit", body: () => <BackgroundSection /> },
      { id: "storage", label: "Storage", icon: HardDrive, keywords: "space disk files clear free", body: () => <StorageSection /> },
      { id: "appearance", label: "Appearance", icon: Palette, keywords: "theme dark light graphite paper", body: () => <AppearanceSection /> },
      { id: "about", label: "About and updates", icon: Info, keywords: "version update install", body: () => <AboutSection /> },
    ],
  },
];

const pages = groups.flatMap((g) => g.pages);

function SettingsScreen() {
  const hash = useLocation({ select: (l) => l.hash });
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [pageId, sub] = hash.split(/\/(.*)/s);
  const current = pages.find((p) => p.id === pageId) ?? pages[0];
  const go = (id: string) => void navigate({ to: "/settings", hash: id, replace: true });

  const found = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    return pages.filter((p) => `${p.label} ${p.keywords}`.toLowerCase().includes(q));
  }, [query]);

  const pick = (id: string) => {
    go(id);
    setQuery("");
  };

  return (
    <>
      <Pane className="w-[260px] shrink-0">
        <div className="flex flex-col gap-3 px-3 pt-4 pb-2">
          <h2 className="px-1 font-display text-[17px] font-semibold tracking-tight">Settings</h2>
          <label className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2.5 size-3.5 text-faint" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && found?.[0]) pick(found[0].id);
                if (e.key === "Escape") setQuery("");
              }}
              placeholder="Search settings"
              aria-label="Search settings"
              className="h-8 w-full rounded-[10px] border border-line bg-surface pr-7 pl-8 text-[13px] text-fg outline-none placeholder:text-faint focus:border-volt/70"
            />
            {query && (
              <button type="button" aria-label="Clear search" onClick={() => setQuery("")} className="absolute right-2 text-faint hover:text-fg">
                <X className="size-3.5" />
              </button>
            )}
          </label>
        </div>
        <nav className="flex-1 overflow-y-auto px-2 pb-3">
          {found ? (
            found.length ? (
              <NavList pages={found} current={current.id} sub={sub} onPick={pick} />
            ) : (
              <p className="px-3 py-2 text-[13px] text-faint">Nothing matches “{query.trim()}”.</p>
            )
          ) : (
            <>
              <ProfileCard active={current.id === "profile"} onClick={() => go("profile")} />
              {groups.map((g) => (
                <div key={g.label} className="mt-4">
                  <div className="px-3 pb-1 text-[11.5px] font-medium tracking-wide text-faint uppercase">{g.label}</div>
                  <NavList pages={g.pages} current={current.id} sub={sub} onPick={go} />
                </div>
              ))}
            </>
          )}
        </nav>
      </Pane>
      <Pane className="min-w-0 flex-1">
        <div className="flex-1 overflow-y-auto">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div key={hash || current.id} {...fade} className="mx-auto flex max-w-[680px] flex-col px-10 py-9">
              {current.body(sub || undefined)}
            </motion.div>
          </AnimatePresence>
        </div>
      </Pane>
    </>
  );
}

function NavList({ pages, current, sub, onPick }: { pages: Page[]; current: string; sub?: string; onPick: (id: string) => void }) {
  return (
    <div className="flex flex-col gap-0.5">
      {pages.map((p) => (
        <div key={p.id}>
          <a
            href={`#${p.id}`}
            aria-current={current === p.id && !sub ? "page" : undefined}
            onClick={(e) => {
              e.preventDefault();
              onPick(p.id);
            }}
            className={cn(
              "relative isolate flex items-center gap-2.5 rounded-[10px] px-3 py-[7px] text-[13.5px]",
              current === p.id ? "text-fg" : "text-muted hover:bg-hover hover:text-fg",
            )}
          >
            {current === p.id && !sub && (
              <motion.span layoutId="settings-nav" transition={spring.snappy} className="absolute inset-0 -z-10 rounded-[10px] bg-surface-2" />
            )}
            <p.icon className={cn("size-4 shrink-0", current === p.id ? "text-volt-text" : "text-faint")} />
            <span className="min-w-0 flex-1 truncate">{p.label}</span>
            <NavHint id={p.id} />
            {p.useSubpages && <SubChevron open={current === p.id} />}
          </a>
          {p.useSubpages && (
            <AnimatePresence initial={false}>
              {current === p.id && <SubNav page={p} sub={sub} onPick={onPick} />}
            </AnimatePresence>
          )}
        </div>
      ))}
    </div>
  );
}

function SubChevron({ open }: { open: boolean }) {
  return (
    <motion.span animate={{ rotate: open ? 90 : 0 }} transition={spring.snappy} className="flex text-faint">
      <ChevronRight className="size-3.5" />
    </motion.span>
  );
}

/** A page's sub-pages, indented under it (Mailbox › each mailbox). */
function SubNav({ page, sub, onPick }: { page: Page; sub?: string; onPick: (id: string) => void }) {
  const items = page.useSubpages!();
  if (items.length === 0) return null;
  return (
    <motion.div {...collapse} className="overflow-hidden">
      <div className="my-0.5 ml-[18px] flex flex-col gap-0.5 border-l border-line pl-2.5">
        {items.map((i) => (
          <a
            key={i.id}
            href={`#${page.id}/${i.id}`}
            aria-current={sub === i.id ? "page" : undefined}
            onClick={(e) => {
              e.preventDefault();
              onPick(`${page.id}/${i.id}`);
            }}
            className={cn(
              "relative isolate flex items-center gap-2 rounded-[9px] px-2.5 py-[5px] text-[13px]",
              sub === i.id ? "text-fg" : "text-muted hover:bg-hover hover:text-fg",
            )}
          >
            {sub === i.id && (
              <motion.span layoutId="settings-nav" transition={spring.snappy} className="absolute inset-0 -z-10 rounded-[9px] bg-surface-2" />
            )}
            {i.dot && <StatusDot state={i.dot} />}
            <span className="min-w-0 flex-1 truncate">{i.label}</span>
          </a>
        ))}
      </div>
    </motion.div>
  );
}

/** A small dot next to a page that wants attention. */
function NavHint({ id }: { id: string }) {
  const profile = useAppState().data?.profile;
  const phase = useUpdates((s) => s.phase);
  if (id === "recovery" && profile && !profile.recoverySaved) return <StatusDot state="warning" />;
  if (id === "about" && phase === "ready") return <StatusDot state="ok" />;
  return null;
}

function ProfileCard({ active, onClick }: { active: boolean; onClick: () => void }) {
  const profile = useAppState().data?.profile;
  if (!profile) return null;
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-3 rounded-xl border p-2.5 text-left",
        active ? "border-line-strong bg-surface-2" : "border-line bg-surface hover:bg-hover",
      )}
    >
      <Avatar name={profile.name} color={profile.color} src={profile.avatar} size="md" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{profile.name}</span>
        <span className="block text-[12px] text-faint">Edit your profile</span>
      </span>
      <ChevronRight className="size-4 text-faint" />
    </button>
  );
}

function Section({ id, title, description, children }: { id: string; title: string; description?: ReactNode; children: ReactNode }) {
  const Icon = pages.find((p) => p.id === id)?.icon;
  return (
    <section id={id}>
      <header className="mb-7 flex items-start gap-4">
        {Icon && (
          <span className="flex size-11 shrink-0 items-center justify-center rounded-[14px] border border-line bg-surface text-volt-text">
            <Icon className="size-5" />
          </span>
        )}
        <div className="min-w-0">
          <h3 className="font-display text-[22px] leading-tight font-semibold tracking-tight">{title}</h3>
          {description && <p className="mt-1.5 max-w-[56ch] leading-relaxed text-muted">{description}</p>}
        </div>
      </header>
      {/* Direct children are spaced by the gap; buttons keep their own width. */}
      <div className="flex flex-col gap-6 [&>*]:mt-0 [&>button]:self-start">{children}</div>
    </section>
  );
}

/** A raised card holding a group of rows. */
const card = "rounded-2xl border border-line bg-surface px-4";

function Row({ title, detail, children }: { title: ReactNode; detail?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-4 border-b border-line py-3.5 last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="font-medium">{title}</div>
        {detail && <div className="mt-0.5 text-[13px] leading-relaxed text-faint">{detail}</div>}
      </div>
      {children}
    </div>
  );
}

const select = "h-9 rounded-[10px] border border-line bg-surface px-2.5 text-fg outline-none";

function useSetting() {
  const settings = useAppState().data?.settings;
  const update = useUpdateSettings();
  return [settings, (patch: Partial<Settings>) => settings && update.mutate({ ...settings, ...patch })] as const;
}

function ProfileSection() {
  const profile = useAppState().data?.profile;
  const setAvatar = useSetAvatar();
  const [picError, setPicError] = useState<string | null>(null);
  const [details, setDetails] = useState(false);
  if (!profile) return null;

  return (
    <Section id="profile" title="Profile" description="How friends see you: your username and picture. selfchat never asks for an email address or phone number.">
      <div className="overflow-hidden rounded-2xl border border-line bg-surface">
        <div
          aria-hidden
          className="h-24"
          style={{
            background: `linear-gradient(120deg, color-mix(in oklab, ${profile.color} 70%, var(--color-surface)), color-mix(in oklab, ${profile.color} 25%, var(--color-surface)))`,
          }}
        />
        <div className="flex items-end gap-4 px-5 pb-5">
          <label className="group relative -mt-10 cursor-pointer rounded-[31px] bg-surface p-1" data-tooltip="Change your picture">
            <Avatar name={profile.name} color={profile.color} src={profile.avatar} size="xl" />
            <span className="absolute inset-1 flex items-center justify-center rounded-[27px] bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100">
              <Camera className="size-5" />
            </span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              className="sr-only"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                setPicError(null);
                try {
                  await setAvatar.mutateAsync(await makeAvatar(file));
                } catch (err) {
                  setPicError(errorMessage(err));
                }
              }}
            />
          </label>
          <div className="min-w-0 flex-1 pb-1">
            <UsernameEditor name={profile.name} color={profile.color} />
            <ProfileStatus status={profile.status ?? null} />
          </div>
          {profile.avatar && (
            <Button size="sm" variant="ghost" className="mb-1" onClick={() => setAvatar.mutate(null)}>
              Remove picture
            </Button>
          )}
        </div>
        {picError && <p className="px-5 pb-4 text-[13px] text-danger">{picError}</p>}
      </div>

      <AboutMe about={profile.about ?? null} />
      <ShareProfile />

      <div className={card}>
        <Row
          title={
            <span className="flex items-center gap-2">
              <ShieldCheck className="size-4 text-volt-text" /> Safety code
            </span>
          }
          detail="You have a different safety code with each friend. Open a friend's profile and compare it with them, in person or on a call: if it matches, nobody is in the middle."
        >
          <Button size="sm" variant="ghost" onClick={() => setDetails((d) => !d)}>
            {details ? "Hide details" : "Show details"}
          </Button>
        </Row>
        <AnimatePresence initial={false}>
          {details && (
            <motion.div {...collapse} className="overflow-hidden">
              <div className="pb-3.5 text-[12.5px]">
                <div className="text-faint">Identity key: the key that proves messages come from you.</div>
                <code data-selectable className="mt-1 block font-mono break-all text-muted">
                  {profile.identityId}
                </code>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </Section>
  );
}

/** "About me": a few lines friends see on your profile, edited in place. */
function AboutMe({ about }: { about: string | null }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(about ?? "");
  const save = useMutation({
    mutationFn: (text: string) => api.setAbout(text),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.state });
      setEditing(false);
    },
  });
  return (
    <div>
      <h4 className="mb-2 px-1 text-[12.5px] font-medium text-muted">About me</h4>
      <div className="rounded-2xl border border-line bg-surface px-4 py-3.5">
        {editing ? (
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate(draft);
            }}
          >
            <Textarea
              autoFocus
              aria-label="About me"
              maxLength={190}
              placeholder="A few lines friends see on your profile"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setEditing(false)}
              className="min-h-20"
            />
            <div className="flex items-center gap-2">
              <span className="flex-1 text-[12px] text-faint tabular-nums">{draft.length} / 190</span>
              {save.error && <span className="text-[13px] text-danger">{errorMessage(save.error)}</span>}
              <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm" variant="primary" disabled={save.isPending || draft.trim() === (about ?? "")}>
                Save
              </Button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => {
              setDraft(about ?? "");
              setEditing(true);
            }}
            className="group flex w-full items-start gap-3 text-left"
          >
            <p className={cn("flex-1 leading-relaxed whitespace-pre-line", about ? "text-fg" : "text-faint")}>
              {about || "Add a few lines about yourself. Friends see them on your profile."}
            </p>
            <Pencil className="mt-1 size-4 shrink-0 text-faint group-hover:text-fg" />
          </button>
        )}
      </div>
    </div>
  );
}

/** Your friend link, to copy or show as a QR code. */
function ShareProfile() {
  const link = useFriendLink().data;
  const open = useUi((s) => s.open);
  const [copied, setCopied] = useState(false);
  if (!link) return null;
  return (
    <div>
      <h4 className="mb-2 px-1 text-[12.5px] font-medium text-muted">Share your profile</h4>
      <div className="flex items-center gap-5 rounded-2xl border border-line bg-surface p-4">
        <div className="shrink-0 rounded-xl bg-white p-2">
          <QRCodeSVG value={link.full} size={104} level="M" bgColor="#ffffff" fgColor="#141514" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="font-medium">Your friend link</div>
          <p className="mt-0.5 text-[13px] text-faint">Anyone with it can send you a friend request. Scan the code with a phone, or copy the link.</p>
          <code data-selectable className="mt-2 block truncate font-mono text-[12.5px] text-muted">
            {link.short}
          </code>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={async () => {
                await navigator.clipboard.writeText(link.full);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy link"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => open("addFriend")}>
              Use a friend code instead
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Your custom status on the profile card, with a pencil to change it. */
function ProfileStatus({ status }: { status: CustomStatus | null }) {
  const [editing, setEditing] = useState(false);
  const shown = statusText(status);
  return (
    <>
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="group mt-0.5 flex max-w-full items-center gap-1.5 text-left text-[13px] text-faint hover:text-fg"
      >
        {shown ? <span className="truncate text-muted">{shown}</span> : <><Smile className="size-3.5" /> Set a custom status</>}
        {shown && <Pencil className="size-3 shrink-0 opacity-0 group-hover:opacity-100" />}
      </button>
      <CustomStatusDialog open={editing} current={status} onClose={() => setEditing(false)} />
    </>
  );
}

/** Your username, with a pencil to change it in place. Enter saves, Escape cancels. */
function UsernameEditor({ name, color }: { name: string; color: string }) {
  const update = useUpdateProfile();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const save = () => {
    const next = draft.trim();
    if (next && next !== name) update.mutate({ name: next, color });
    setEditing(false);
  };

  if (editing)
    return (
      <form
        className="flex items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <Input
          autoFocus
          aria-label="Username"
          maxLength={64}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && setEditing(false)}
          onFocus={(e) => e.target.select()}
          className="-my-1 h-9 max-w-[280px] font-display text-lg font-semibold"
        />
        <Button size="icon" variant="primary" type="submit" aria-label="Save username" disabled={!draft.trim()}>
          <Check />
        </Button>
        <Button size="icon" variant="ghost" type="button" aria-label="Cancel" onClick={() => setEditing(false)}>
          <X />
        </Button>
      </form>
    );

  return (
    <button
      type="button"
      onClick={() => {
        setDraft(name);
        setEditing(true);
      }}
      className="group flex max-w-full items-center gap-2 rounded-lg text-left"
      aria-label={`Username: ${name}. Change it`}
      data-tooltip="Change your username"
    >
      <span className="truncate font-display text-xl font-semibold tracking-tight">{name}</span>
      <Pencil className="size-4 shrink-0 text-faint group-hover:text-fg" />
    </button>
  );
}

function RecoverySection() {
  const profile = useAppState().data?.profile;
  const [show, setShow] = useState(false);
  const words = useRecoveryWords(show);
  const open = useUi((s) => s.open);
  if (!profile) return null;
  const saved = profile.recoverySaved;
  return (
    <Section
      id="recovery"
      title="Recovery words"
      description="24 words that get your account back if you lose all your devices. Write them down and keep them somewhere private."
    >
      <div
        className={cn(
          "flex items-center gap-4 rounded-2xl border px-5 py-4",
          saved ? "border-line bg-surface" : "border-warning/40 bg-warning/10",
        )}
      >
        <span
          className={cn(
            "flex size-10 shrink-0 items-center justify-center rounded-xl",
            saved ? "bg-success/15 text-success" : "bg-warning/20 text-warning",
          )}
        >
          {saved ? <Check className="size-5" /> : <KeyRound className="size-5" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-medium">{saved ? "You've saved your recovery words" : "You haven't saved your recovery words yet"}</p>
          <p className="text-[13px] text-muted">
            {saved ? "Keep them safe. Anyone with them can open your account." : "Without them, losing your devices means losing your account."}
          </p>
        </div>
        {!saved && (
          <Button size="sm" variant="primary" onClick={() => open("recovery")}>
            Save now
          </Button>
        )}
        <Button size="sm" onClick={() => setShow((s) => !s)}>
          {show ? "Hide words" : "Show words"}
        </Button>
      </div>
      <AnimatePresence initial={false}>
        {show && words.data && (
          <motion.div {...collapse} className="overflow-hidden">
            <div className="flex flex-col gap-4">
              <WordsGrid words={words.data} />
              <SaveWordsActions words={words.data} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </Section>
  );
}

function DevicesSection() {
  const devices = useDevices().data ?? [];
  const link = useAddDevice();
  const remove = useRemoveDevice();
  const [adding, setAdding] = useState(false);
  const [code, setCode] = useState("");
  const [added, setAdded] = useState<string | null>(null);
  return (
    <Section
      id="devices"
      title="Your devices"
      description="Use selfchat on your computer, laptop and phone. Every device gets all your friends and chats, and they stay in sync."
    >
      <div className={card}>
        {devices.map((d) => (
          <Row
            key={d.id}
            title={
              <span className="flex items-center gap-2">
                <DeviceIcon name={d.name} /> {d.name}
                {d.thisDevice && <span className="text-[12px] font-normal text-faint">This device</span>}
              </span>
            }
            detail={
              d.thisDevice
                ? "The device you're using now."
                : d.online
                  ? "Online"
                  : d.lastSeen
                    ? `Last seen ${new Date(d.lastSeen).toLocaleString()}`
                    : `Added ${new Date(d.addedAt).toLocaleDateString()}`
            }
          >
            {d.thisDevice ? (
              <span className="flex items-center gap-1.5 text-[13px] text-muted">
                <StatusDot state="ok" /> Online
              </span>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                disabled={remove.isPending}
                onClick={() => {
                  if (confirm(`Remove ${d.name}? It will stop getting your messages. You can add it again later.`))
                    remove.mutate(d.id);
                }}
              >
                Remove
              </Button>
            )}
          </Row>
        ))}
      </div>

      {added && (
        <p className="mt-3 flex items-center gap-2 text-[13px] text-muted">
          <StatusDot state="ok" /> Added {added}. Your chats are on it now.
        </p>
      )}

      {adding ? (
        <form
          className="mt-3 flex flex-col gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const name = await link.mutateAsync(code.trim());
              setAdded(name);
              setCode("");
              setAdding(false);
            } catch {
              // Shown below.
            }
          }}
        >
          <Field
            label="Code from the new device"
            hint={'On the new device, install selfchat and choose "I already use selfchat". Type the code it shows.'}
            error={link.error ? errorMessage(link.error) : undefined}
          >
            <div className="flex gap-2">
              <Input
                autoFocus
                placeholder="7KQ2-M9XD"
                maxLength={11}
                className="font-mono tracking-widest uppercase"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
              <Button variant="primary" type="submit" disabled={code.replace(/[\s-]/g, "").length !== 8 || link.isPending}>
                {link.isPending ? "Adding…" : "Add"}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setAdding(false)}>
                Cancel
              </Button>
            </div>
          </Field>
          {link.isPending && (
            <p className="text-[13px] text-faint">Finding the new device and sending your chats. This can take up to a minute.</p>
          )}
        </form>
      ) : (
        <Button className="mt-3" onClick={() => { setAdded(null); link.reset(); setAdding(true); }}>
          <Smartphone /> Add a device
        </Button>
      )}
      <TailscaleNote />
    </Section>
  );
}

function DeviceIcon({ name }: { name: string }) {
  const Icon = /phone|android/i.test(name) ? Smartphone : /mac|laptop/i.test(name) ? Laptop : Monitor;
  return <Icon className="size-4 text-muted" />;
}

function TailscaleNote() {
  const net = useNetworkStatus().data;
  if (!net?.tailscale) return null;
  return (
    <p className="mt-3 flex items-center gap-2 text-[13px] text-muted">
      <StatusDot state="ok" /> Tailscale found. Your devices on it connect to each other directly, wherever they are.
    </p>
  );
}

/** A mailbox's name: "This device" for the built-in one here, the name you gave it, another device's built-in one, or its short id. */
function mailboxName(n: Mailbox) {
  if (n.builtin) return "This device";
  if (n.name) return n.name;
  if (n.builtinOn) return `Built-in mailbox on ${n.builtinOn}`;
  return `${n.id.slice(0, 12)}…`;
}

function MailboxSection() {
  const [s] = useSetting();
  const nodes = useMailboxes().data ?? [];
  const mailbox = useSetMailbox();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  if (!s) return null;
  return (
    <Section
      id="node"
      title="Mailbox"
      description="Messages go straight from device to device. A mailbox holds them while your devices are off, so nothing gets missed."
    >
      <div className={card}>
        <Row
          title="Built-in mailbox"
          detail="Use this computer as your mailbox while it's on. It holds messages for your other devices, and from friends who write while you're away. It can't read them."
        >
          <Switch label="Built-in mailbox" checked={s.builtinMailbox} disabled={mailbox.isPending} onCheckedChange={(v) => mailbox.mutate(v)} />
        </Row>
      </div>
      {mailbox.error && <p className="text-[13px] text-danger">{errorMessage(mailbox.error)}</p>}

      {nodes.length > 0 && (
        <div>
          <h4 className="mb-2 px-1 text-[12.5px] font-medium text-muted">Mailboxes in use</h4>
          <div className="overflow-hidden rounded-2xl border border-line bg-surface">
            {nodes.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => void navigate({ to: "/settings", hash: `node/${n.id}`, replace: true })}
                className="flex w-full items-center gap-3 border-b border-line px-4 py-3.5 text-left last:border-b-0 hover:bg-hover"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-line text-muted">
                  {n.builtin || n.builtinOn ? <Monitor className="size-4" /> : <Server className="size-4" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 font-medium">
                    <StatusDot state={n.online ? "ok" : "warning"} />
                    <span className={cn("truncate", !n.builtin && !n.name && "font-mono text-[13px]")}>{mailboxName(n)}</span>
                  </span>
                  <span className="block pl-[18px] text-[13px] text-faint">
                    {n.builtinOn && n.name
                      ? `The built-in mailbox on ${n.builtinOn}.`
                      : n.online
                      ? n.builtin
                        ? "The built-in mailbox, while this computer is on."
                        : "Online, and holding your messages while you're away."
                      : n.lastSeen
                        ? `Last reached ${new Date(n.lastSeen).toLocaleString()}.`
                        : "Not connected yet."}
                  </span>
                </span>
                <ChevronRight className="size-4 text-faint" />
              </button>
            ))}
          </div>
        </div>
      )}

      <AnimatePresence mode="wait" initial={false}>
        {adding ? (
          <motion.div key="add" {...fade}>
            <AddServer onClose={() => setAdding(false)} />
          </motion.div>
        ) : (
          <motion.div key="button" {...fade} className="self-start">
            <Button onClick={() => setAdding(true)}>
              <Server /> Add a mailbox server
            </Button>
          </motion.div>
        )}
      </AnimatePresence>

      <HoldForFriends hasMailbox={s.builtinMailbox || nodes.length > 0} />

      <div className="grid gap-3 sm:grid-cols-2">
        <Explainer
          icon={<Server className="size-4" />}
          title="A mailbox server"
          body="selfchat-server on a home server, a NAS, a Raspberry Pi or a rented server, set up with one command. It's on all the time, it's only for you, and it can't read your messages."
        />
        <Explainer
          icon={<Users className="size-4" />}
          title="Community servers"
          body="Servers people run for spaces, with rooms for a group of people. Your direct chats and groups never go through them."
        />
      </div>
    </Section>
  );
}

/** Settings › Mailbox › one mailbox: how it's reached, its health, what it holds. */
function MailboxDetailsSection({ id }: { id: string }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const node = (useMailboxes().data ?? []).find((n) => n.id === id);
  const details = useQuery({ queryKey: ["mailbox-details", id], queryFn: () => api.mailboxDetails(id), refetchInterval: 15_000, enabled: !!node });
  const remove = useRemoveMailbox();
  const [forgotten, setForgotten] = useState<string[]>([]);
  const back = () => void navigate({ to: "/settings", hash: "node", replace: true });

  if (!node) {
    return (
      <Section id="node" title="Mailbox" description="That mailbox isn't one of yours any more.">
        <Button onClick={back}>Back to Mailbox</Button>
      </Section>
    );
  }
  const d = details.data;
  const h = d?.holds;
  const canName = node.features.includes("name");
  return (
    <section id={`node/${id}`}>
      <button type="button" onClick={back} className="mb-3 text-[12.5px] text-faint hover:text-fg">
        Mailbox <span className="text-muted">›</span> <span className="text-muted">{mailboxName(node)}</span>
      </button>
      <header className="mb-7 flex items-start gap-4">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-[14px] border border-line bg-surface text-volt-text">
          {node.builtin ? <Monitor className="size-5" /> : <Server className="size-5" />}
        </span>
        <div className="min-w-0 flex-1">
          {node.builtin ? (
            <h3 className="font-display text-[22px] leading-tight font-semibold tracking-tight">This device</h3>
          ) : (
            <MailboxNameEditor id={id} name={node.name} canName={canName} />
          )}
          <p className="mt-1.5 flex items-center gap-2 text-muted">
            <StatusDot state={node.online ? "ok" : "warning"} />
            {node.builtin
              ? "The built-in mailbox, running inside selfchat on this computer."
              : node.builtinOn
                ? `The built-in mailbox on ${node.builtinOn}. ${node.online ? "Online" : "Offline: it works while that computer is on"}.`
                : node.online
                  ? "Online"
                  : "Offline"}
          </p>
        </div>
        <Button size="sm" variant="ghost" disabled={details.isFetching} onClick={() => void details.refetch()} aria-label="Check again">
          <RefreshCw className={cn(details.isFetching && "animate-spin")} />
        </Button>
      </header>

      <div className="flex flex-col gap-6">
        {d?.error && (
          <div className="rounded-2xl border border-warning/40 bg-warning/10 px-4 py-3 text-[13px]">Couldn't reach it just now: {d.error}</div>
        )}

        <div>
          <h4 className="mb-2 px-1 text-[12.5px] font-medium text-muted">Connection</h4>
          <div className={card}>
            <Row
              title={d?.connection ? (d.connection.direct ? "Direct" : "Through a relay") : "Not connected right now"}
              detail={
                d?.connection
                  ? d.connection.direct
                    ? `Straight from this device${d.connection.via ? `, at ${d.connection.via}` : ""}. The fastest way.`
                    : `Through ${d.connection.via ?? "a relay"}. The relay can't read anything, but it's slower than a direct connection.`
                  : "This device connects when it next collects mail."
              }
            >
              {d?.connection?.rttMs != null && <span className="text-[13px] text-muted tabular-nums">{d.connection.rttMs} ms</span>}
            </Row>
          </div>
        </div>

        <div>
          <h4 className="mb-2 px-1 text-[12.5px] font-medium text-muted">Health</h4>
          <div className={card}>
            <Row title="Last reached" detail={node.lastSeen ? new Date(node.lastSeen).toLocaleString() : "Never"} />
            <Row title="Running since" detail={d?.startedAt ? new Date(d.startedAt).toLocaleString() : d ? "Its version doesn't say" : "…"} />
            <Row title="Version" detail={d?.version ? `selfchat-server ${d.version}` : "…"} />
          </div>
        </div>

        {h && (
          <div>
            <h4 className="mb-2 px-1 text-[12.5px] font-medium text-muted">What it holds</h4>
            <div className={card}>
              <Row title="Messages waiting" detail={`${h.mailWaiting} ${h.mailWaiting === 1 ? "message" : "messages"}`}>
                <span className="text-[13px] text-muted">{formatSize(h.mailBytes)}</span>
              </Row>
              <Row title="Files" detail={`${h.files} ${h.files === 1 ? "file" : "files"}`}>
                <span className="text-[13px] text-muted">{formatSize(h.fileBytes)}</span>
              </Row>
              <Row title="Backups" detail={`${h.backups} kept`}>
                <span className="text-[13px] text-muted">{formatSize(h.backupBytes)}</span>
              </Row>
              <Row title="Disk" detail={h.diskFree != null ? `${formatSize(h.diskFree)} free` : "Free space unknown"}>
                <span className="text-[13px] text-muted">{formatSize(h.diskUsed)} used</span>
              </Row>
            </div>
          </div>
        )}

        {h && h.devices.length > 0 && (
          <div>
            <h4 className="mb-2 px-1 text-[12.5px] font-medium text-muted">Your devices on it</h4>
            <div className={card}>
              {h.devices.map((dev) => (
                <Row
                  key={dev.id}
                  title={
                    <span className="flex items-center gap-2">
                      <DeviceIcon name={dev.name} /> {dev.name}
                      {dev.thisDevice && <span className="text-[12px] font-normal text-faint">This device</span>}
                    </span>
                  }
                  detail={`Last collected ${new Date(dev.lastSeen).toLocaleString()}${dev.waiting ? `. ${dev.waiting} waiting for it` : ""}.`}
                >
                  {!dev.thisDevice &&
                    (forgotten.includes(dev.id) ? (
                      <span className="text-[12px] text-faint">Forgotten</span>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={async () => {
                          if (!confirm(`Make this mailbox forget ${dev.name}? It stops holding messages and backups for it.`)) return;
                          await api.forgetMailboxDevice(id, dev.id);
                          setForgotten((f) => [...f, dev.id]);
                          void qc.invalidateQueries({ queryKey: ["mailbox-details", id] });
                        }}
                      >
                        Forget
                      </Button>
                    ))}
                </Row>
              ))}
            </div>
          </div>
        )}

        {node.builtinOn && (
          <div className={card}>
            <Row
              title="Turn it off"
              detail={`It's ${node.builtinOn}'s built-in mailbox, so turn it off there: Settings › Mailbox › Built-in mailbox. Then it goes from all your devices.`}
            />
          </div>
        )}

        {!node.builtin && !node.builtinOn && (
          <div className={card}>
            <Row title="Remove this mailbox" detail="Your devices stop using it, all of them. Whatever it holds stays on the server until you delete it there, and you can pair it again later.">
              <Button
                size="sm"
                variant="ghost"
                className="text-danger"
                disabled={remove.isPending}
                onClick={async () => {
                  if (!confirm(`Remove ${mailboxName(node)} from all your devices? They stop collecting messages from it.`)) return;
                  await remove.mutateAsync(id);
                  back();
                }}
              >
                Remove
              </Button>
            </Row>
          </div>
        )}
      </div>
    </section>
  );
}

/** A mailbox's name, with a pencil to change it. Every device of yours sees it. */
function MailboxNameEditor({ id, name, canName }: { id: string; name: string | null; canName: boolean }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name ?? "");
  const rename = useMutation({
    mutationFn: (next: string | null) => api.renameMailbox(id, next),
    onSuccess: (nodes) => {
      qc.setQueryData(["mailbox-servers"], nodes);
      setEditing(false);
    },
  });
  if (editing)
    return (
      <form
        className="flex flex-col gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          rename.mutate(draft.trim() || null);
        }}
      >
        <div className="flex items-center gap-1.5">
          <Input
            autoFocus
            aria-label="Mailbox name"
            maxLength={64}
            placeholder="Home server"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setEditing(false)}
            onFocus={(e) => e.target.select()}
            className="-my-1 h-9 max-w-[320px] font-display text-lg font-semibold"
          />
          <Button size="icon" variant="primary" type="submit" aria-label="Save name" disabled={rename.isPending}>
            <Check />
          </Button>
          <Button size="icon" variant="ghost" type="button" aria-label="Cancel" onClick={() => setEditing(false)}>
            <X />
          </Button>
        </div>
        {rename.error && <span className="text-[13px] text-danger">{errorMessage(rename.error)}</span>}
      </form>
    );
  return (
    <button
      type="button"
      disabled={!canName}
      onClick={() => {
        setDraft(name ?? "");
        setEditing(true);
      }}
      className="group flex max-w-full items-center gap-2 text-left disabled:cursor-default"
      data-tooltip={canName ? "Rename" : "Update selfchat-server to name it"}
    >
      <h3 className={cn("truncate font-display text-[22px] leading-tight font-semibold tracking-tight", !name && "text-muted")}>
        {name || "Unnamed mailbox"}
      </h3>
      {canName && <Pencil className="size-4 shrink-0 text-faint group-hover:text-fg" />}
    </button>
  );
}

function Explainer({ icon, title, body }: { icon: ReactNode; title: string; body: string }) {
  return (
    <div className="rounded-xl border border-line p-4">
      <div className="flex items-center gap-2 font-medium">
        <span className="text-muted">{icon}</span> {title}
      </div>
      <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{body}</p>
    </div>
  );
}

const dot: Record<CheckState, DotState> = { ok: "ok", warning: "warning", problem: "problem", notYet: "idle" };

function ConnectionSection() {
  const check = useConnectionCheck();
  const navigate = useNavigate();
  return (
    <Section id="connection" title="Connection check" description="A quick look at what's working right now.">
      <div className={card}>
        {check.data?.map((item) => (
          <Row
            key={item.id}
            title={
              <span className="flex items-center gap-2.5">
                <StatusDot state={dot[item.state]} /> {item.label}
              </span>
            }
            detail={<span className="pl-[18px]">{item.detail}</span>}
          >
            {item.fix && (
              <Button size="sm" onClick={() => void navigate({ to: "/settings", hash: "node", replace: true })}>
                {item.fix}
              </Button>
            )}
            {item.state === "notYet" && item.id !== "tailscale" && <span className="text-[12px] text-faint">Coming soon</span>}
          </Row>
        ))}
      </div>
      <Button className="mt-3" size="sm" variant="ghost" onClick={() => check.refetch()} disabled={check.isFetching}>
        <RefreshCw className={cn(check.isFetching && "animate-spin")} /> Check again
      </Button>
    </Section>
  );
}

function BlockedSection() {
  const blocked = useBlocked().data ?? [];
  const actions = usePeopleActions();
  return (
    <Section id="blocked" title="Blocked people" description="Blocked people can't message you or see when you're online. They aren't told you blocked them.">
      {blocked.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-line px-6 py-10 text-center">
          <Ban className="size-6 text-faint" />
          <p className="font-medium">You haven't blocked anyone</p>
          <p className="max-w-[40ch] text-[13px] text-faint">To block someone, right-click their name or open their chat.</p>
        </div>
      ) : (
        <div className={card}>
          {blocked.map((c) => (
            <div key={c.identityId} className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0">
              <Avatar name={c.name} color={c.color} src={c.avatar} size="sm" />
              <span className="min-w-0 flex-1 truncate font-medium">{c.name}</span>
              <Button size="sm" variant="ghost" onClick={() => void actions.unblock(c)}>
                Unblock
              </Button>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

function BackupsSection() {
  const [note, setNote] = useState<string | null>(null);
  const [s, set] = useSetting();
  const nodes = useMailboxes().data ?? [];
  const last = useQuery({ queryKey: ["last-backup"], queryFn: () => api.lastMailboxBackup(), refetchInterval: 5000 });
  const [asked, setAsked] = useState(false);
  return (
    <Section
      id="backups"
      title="Backups"
      description="A copy of your chats and contacts, locked with your recovery words. Nobody can open it without them."
    >
      <div className={card}>
        <Row
          title="Back up to your mailbox every day"
          detail={
            nodes.length === 0
              ? "You need a mailbox first (see Mailbox). With one, a new device can get everything back with just your recovery words."
              : last.data
                ? `Last backup ${new Date(last.data).toLocaleString()}.`
                : "Not backed up yet."
          }
        >
          {nodes.length > 0 && (
            <Button
              size="sm"
              variant="ghost"
              disabled={asked}
              onClick={async () => {
                setAsked(true);
                await api.backUpNow();
                setTimeout(() => setAsked(false), 5000);
              }}
            >
              {asked ? "Backing up…" : "Back up now"}
            </Button>
          )}
          {s && (
            <Switch
              label="Back up to your mailbox every day"
              checked={s.autoBackup}
              disabled={nodes.length === 0}
              onCheckedChange={(v) => set({ autoBackup: v })}
            />
          )}
        </Row>
      </div>
      <div className="flex items-center gap-3">
        <Button
          onClick={async () => {
            setNote(null);
            try {
              if (await api.exportBackupAs()) setNote("Backup saved.");
            } catch (e) {
              setNote(errorMessage(e));
            }
          }}
        >
          <Download /> Save a backup file
        </Button>
        {note && <span className="text-[13px] text-muted">{note}</span>}
      </div>
    </Section>
  );
}

/** "Windows", "your Mac" or "your computer", for start-up wording. */
function systemName() {
  const ua = navigator.userAgent;
  return ua.includes("Windows") ? "Windows" : ua.includes("Mac") ? "your Mac" : "your computer";
}

function BackgroundSection() {
  const [s, set] = useSetting();
  const qc = useQueryClient();
  const login = useQuery({ queryKey: ["start-at-login"], queryFn: () => api.startAtLogin() });
  const [error, setError] = useState<string | null>(null);
  const nodes = useMailboxes().data ?? [];
  const mailboxOn = s?.builtinMailbox || nodes.length > 0;
  if (!s) return null;
  const system = systemName();
  const startsWithSystem = login.data ?? false;
  return (
    <Section
      id="background"
      title="Running in the background"
      description="Keep selfchat running so messages reach you and your mailbox keeps working, even with the window closed. To quit completely, right-click the selfchat icon in the tray (the menu bar on a Mac) and choose Quit."
    >
      <div className={card}>
        <Row
          title="Keep running when you close the window"
          detail={
            s.closeToTray
              ? "Closing the window hides selfchat in the tray. It keeps running there."
              : mailboxOn
                ? "Closing the window quits selfchat, and your mailbox stops until you open it again."
                : "Closing the window quits selfchat."
          }
        >
          <Switch label="Keep running when you close the window" checked={s.closeToTray} onCheckedChange={(v) => set({ closeToTray: v })} />
        </Row>
        <Row title={`Start with ${system}`} detail={error ?? `Open selfchat when you sign in to ${system === "Windows" ? "your PC" : system}.`}>
          <Switch
            label={`Start with ${system}`}
            checked={startsWithSystem}
            disabled={login.isLoading}
            onCheckedChange={async (v) => {
              setError(null);
              try {
                qc.setQueryData(["start-at-login"], await api.setStartAtLogin(v));
              } catch (e) {
                setError(errorMessage(e));
              }
            }}
          />
        </Row>
        <Row
          title="Start minimised"
          detail={
            startsWithSystem
              ? s.startMinimized
                ? "When selfchat starts by itself, it opens in the tray without a window."
                : "When selfchat starts by itself, its window opens."
              : `Turn on Start with ${system} to use this.`
          }
        >
          <Switch
            label="Start minimised"
            // Only means something when selfchat starts with the computer.
            checked={startsWithSystem && s.startMinimized}
            disabled={!startsWithSystem}
            onCheckedChange={(v) => set({ startMinimized: v })}
          />
        </Row>
        <Row
          title="Show as Away"
          detail={
            s.awayAfterMin === 0
              ? "You stay Online while selfchat runs, unless you pick another status."
              : `Friends see you as Away after ${s.awayAfterMin} minutes without using the computer, and while it's locked. You're Online again as soon as you're back.`
          }
        >
          <select aria-label="Show as Away" className={select} value={s.awayAfterMin} onChange={(e) => set({ awayAfterMin: Number(e.target.value) })}>
            <option value={5}>After 5 minutes</option>
            <option value={10}>After 10 minutes</option>
            <option value={15}>After 15 minutes</option>
            <option value={30}>After 30 minutes</option>
            <option value={0}>Never</option>
          </select>
        </Row>
      </div>
    </Section>
  );
}

function SoundsSection() {
  const [s, set] = useSetting();
  if (!s) return null;
  return (
    <Section
      id="sounds"
      title="Sounds"
      description="Sounds play whether selfchat is in front, behind other windows or minimised. Do not disturb turns them all off."
    >
      <div className={card}>
        <Row title="New message" detail="A soft chime when a message arrives, unless you're already reading that chat.">
          <Button size="sm" variant="ghost" onClick={() => playRaw("message", s.soundVolume)}>
            <Volume2 /> Play
          </Button>
          <Switch label="New message" checked={s.soundMessages} onCheckedChange={(v) => set({ soundMessages: v })} />
        </Row>
        <Row title="Message sent" detail="A quiet sound when you send a message.">
          <Button size="sm" variant="ghost" onClick={() => playRaw("sent", s.soundVolume)}>
            <Volume2 /> Play
          </Button>
          <Switch label="Message sent" checked={s.soundSent} onCheckedChange={(v) => set({ soundSent: v })} />
        </Row>
        <Row title="Volume" detail="How loud selfchat's sounds are.">
          <VolumeSlider value={s.soundVolume} onChange={(v) => set({ soundVolume: v })} />
        </Row>
      </div>
    </Section>
  );
}

/** A volume slider that shows its value while you drag it. */
function VolumeSlider({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [live, setLive] = useState<number | null>(null);
  const shown = live ?? value;
  return (
    <div className="flex items-center gap-3">
      <div className="relative w-44">
        <AnimatePresence>
          {live !== null && (
            <motion.span
              {...popUp}
              className="pointer-events-none absolute -top-8 -translate-x-1/2 rounded-lg border border-line-strong bg-surface-2 px-2 py-0.5 text-[12px] font-medium text-fg tabular-nums shadow-pane"
              style={{ left: `calc(${shown}% + ${8 - shown * 0.16}px)` }}
            >
              {shown}
            </motion.span>
          )}
        </AnimatePresence>
        <input
          type="range"
          min={0}
          max={100}
          step={5}
          aria-label="Volume"
          aria-valuetext={`${shown}%`}
          value={shown}
          onChange={(e) => setLive(Number(e.target.value))}
          onPointerUp={() => {
            if (live !== null) {
              onChange(live);
              playRaw("message", live);
            }
            setLive(null);
          }}
          onKeyUp={() => {
            if (live !== null) onChange(live);
            setLive(null);
          }}
          className="w-full accent-[var(--color-volt)]"
        />
      </div>
      <span className="w-9 text-right text-[13px] text-muted tabular-nums">{shown}%</span>
    </div>
  );
}

function StorageSection() {
  const qc = useQueryClient();
  const info = useQuery({ queryKey: ["storage"], queryFn: () => api.storageInfo() });
  const [freed, setFreed] = useState<number | null>(null);
  const d = info.data;
  return (
    <Section id="storage" title="Storage" description="How much space files use on this device. Messages themselves take up very little.">
      <div className={card}>
        <Row title="Files you sent" detail="Kept so friends can still download them from you.">
          <span className="text-[13px] text-muted">{d ? formatSize(d.sentBytes) : "…"}</span>
        </Row>
        <Row title="Files you received" detail="Clear them to free up space. You can download them again from the chat.">
          <span className="text-[13px] text-muted">{d ? formatSize(d.receivedBytes) : "…"}</span>
          <Button
            size="sm"
            disabled={!d || d.receivedBytes === 0}
            onClick={async () => {
              if (!confirm("Remove files friends sent you from this device? You can download them again from the chat.")) return;
              setFreed(await api.clearReceivedFiles());
              void qc.invalidateQueries({ queryKey: ["storage"] });
              void qc.invalidateQueries({ queryKey: ["messages"] });
            }}
          >
            Clear
          </Button>
        </Row>
        {d?.chats.slice(0, 6).map((c) => (
          <Row key={c.chatId} title={c.title || "Chat"} detail={`${c.files} file${c.files === 1 ? "" : "s"}`}>
            <span className="text-[13px] text-muted">{formatSize(c.bytes)}</span>
          </Row>
        ))}
      </div>
      {freed !== null && <p className="mt-2 text-[13px] text-muted">Freed {formatSize(freed)}.</p>}
    </Section>
  );
}

function MediaSection() {
  const [s, set] = useSetting();
  if (!s) return null;
  return (
    <Section
      id="media"
      title="Files"
      description="Send files up to 100 MB each, end-to-end encrypted. Friends download them from your device, or from your mailbox when you're offline."
    >
      <div className={card}>
        <Row title="Photo size" detail="Photos are resized to this before sending, and their location and camera details are removed. To send a photo as it is, tick Original quality.">
          <select className={select} value={s.photoMaxPx} onChange={(e) => set({ photoMaxPx: Number(e.target.value) })}>
            <option value={1600}>1,600 px</option>
            <option value={2560}>2,560 px</option>
            <option value={4096}>4,096 px</option>
          </select>
        </Row>
        <Row
          title="Download files automatically"
          detail="Files up to this size download as soon as they arrive. Bigger ones wait until you click Download."
        >
          <select className={select} value={s.autoDownloadMb} onChange={(e) => set({ autoDownloadMb: Number(e.target.value) })}>
            <option value={0}>Never</option>
            <option value={10}>Up to 10 MB</option>
            <option value={50}>Up to 50 MB</option>
            <option value={200}>Up to 200 MB</option>
          </select>
        </Row>
      </div>
    </Section>
  );
}

/** Each theme's own colours, so its preview shows it whatever theme is on. */
const themePreview = {
  graphite: { ground: "#111211", pane: "#191a19", surface: "#2a2c2a", line: "#2e312e", fg: "#eceee8" },
  paper: { ground: "#e4e2db", pane: "#f6f5f1", surface: "#eeede8", line: "#dcd9d0", fg: "#1a1b19" },
};

function ThemeMini({ t }: { t: (typeof themePreview)["paper"] }) {
  return (
    <div className="flex h-full gap-1 p-1.5" style={{ background: t.ground }}>
      <div className="flex w-1/3 flex-col gap-1 rounded-[5px] p-1.5" style={{ background: t.pane }}>
        {[70, 55, 80].map((w) => (
          <div key={w} className="h-1.5 rounded-full" style={{ width: `${w}%`, background: t.line }} />
        ))}
      </div>
      <div className="flex flex-1 flex-col justify-end gap-1 rounded-[5px] p-1.5" style={{ background: t.pane }}>
        <div className="h-2 w-3/5 rounded-full" style={{ background: t.surface }} />
        <div className="h-2 w-2/5 self-end rounded-full bg-[#c8f542]" />
        <div className="mt-0.5 h-2.5 rounded-[4px] border" style={{ borderColor: t.line, background: t.surface }} />
      </div>
    </div>
  );
}

function AppearanceSection() {
  const [s, set] = useSetting();
  if (!s) return null;
  const options: { id: Theme; label: string; icon: ReactNode; preview: ReactNode }[] = [
    { id: "graphite", label: "Graphite", icon: <Moon />, preview: <ThemeMini t={themePreview.graphite} /> },
    { id: "paper", label: "Paper", icon: <Sun />, preview: <ThemeMini t={themePreview.paper} /> },
    {
      id: "system",
      label: "Match system",
      icon: <Monitor />,
      preview: (
        <div className="relative h-full">
          <ThemeMini t={themePreview.paper} />
          <div className="absolute inset-0 [clip-path:polygon(100%_0,100%_100%,0_100%)]">
            <ThemeMini t={themePreview.graphite} />
          </div>
        </div>
      ),
    },
  ];
  return (
    <Section id="appearance" title="Appearance" description="Choose how selfchat looks. Match system follows your computer's light or dark setting.">
      <div className="grid grid-cols-3 gap-3">
        {options.map((o) => {
          const on = s.theme === o.id;
          return (
            <button
              key={o.id}
              type="button"
              aria-pressed={on}
              onClick={() => set({ theme: o.id })}
              className={cn(
                "overflow-hidden rounded-2xl border bg-surface text-left",
                on ? "border-volt ring-1 ring-volt" : "border-line hover:border-line-strong",
              )}
            >
              <div className="h-24 border-b border-line">{o.preview}</div>
              <div className="flex items-center gap-2 px-3.5 py-2.5 [&_svg]:size-4">
                <span className={on ? "text-volt-text" : "text-muted"}>{o.icon}</span>
                <span className="flex-1 font-medium">{o.label}</span>
                {on && <Check className="text-volt-text" />}
              </div>
            </button>
          );
        })}
      </div>
    </Section>
  );
}

function AboutSection() {
  const { version, phase, next, progress, error, lastChecked, check, installNow } = useUpdates();
  const checked = lastChecked ? ` Last checked ${new Date(lastChecked).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.` : "";
  const status =
    phase === "checking"
      ? "Checking for updates…"
      : phase === "downloading"
        ? `Downloading selfchat ${next}… ${Math.round(progress * 100)}%`
        : phase === "ready"
          ? `selfchat ${next} is ready. Restart now to install it, or it installs the next time you open selfchat.`
          : phase === "installing"
            ? "Installing and restarting…"
            : phase === "upToDate"
              ? `You have the latest version.${checked}`
              : phase === "error"
                ? `The update didn't finish: ${error}`
                : `selfchat checks when it opens and every 30 minutes, and downloads updates in the background.${checked}`;
  return (
    <Section
      id="about"
      title="About and updates"
      description="selfchat updates itself. Every update is signed, and selfchat checks the signature before installing it."
    >
      <div className={card}>
        <Row title={`selfchat ${version ?? (api.kind === "preview" ? "browser preview" : "")}`} detail={status}>
          {phase === "ready" ? (
            <Button size="sm" variant="primary" onClick={() => void installNow()}>
              <RefreshCw /> Restart to update
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={api.kind === "preview" || ["checking", "downloading", "installing"].includes(phase)}
              onClick={() => void check(true)}
            >
              <RefreshCw className={cn(phase === "checking" && "animate-spin")} /> Check now
            </Button>
          )}
        </Row>
      </div>
    </Section>
  );
}
