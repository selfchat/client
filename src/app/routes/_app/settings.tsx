import { useEffect, useState, type ReactNode } from "react";
import { createFileRoute, useLocation } from "@tanstack/react-router";
import { Download, KeyRound, Laptop, Monitor, Moon, RefreshCw, Smartphone, Sun } from "lucide-react";
import { Avatar, Button, Field, Input, Pane, StatusDot, Switch, cn, type DotState } from "@selfchat/ui";
import { AVATAR_COLORS, api, errorMessage, type CheckState, type Settings, type Theme } from "../../core/api";
import {
  useAppState,
  useConnectionCheck,
  usePairNode,
  usePersonalNodes,
  useRemoveNode,
  useRecoveryWords,
  useUpdateProfile,
  useUpdateSettings,
} from "../../core/queries";
import { useUi } from "../../core/ui-store";
import { useUpdates } from "../../core/updates";
import { SaveWordsActions, WordsGrid } from "../../components/recovery";

export const Route = createFileRoute("/_app/settings")({
  component: SettingsScreen,
});

const sections = [
  ["account", "Your account"],
  ["recovery", "Recovery words"],
  ["devices", "Devices"],
  ["node", "Personal node"],
  ["connection", "Connection check"],
  ["backups", "Backups"],
  ["media", "Photos and videos"],
  ["appearance", "Appearance"],
  ["about", "About and updates"],
] as const;

function SettingsScreen() {
  const hash = useLocation({ select: (l) => l.hash });
  const [current, setCurrent] = useState<string>("account");

  useEffect(() => {
    if (hash) document.getElementById(hash)?.scrollIntoView({ block: "start" });
  }, [hash]);

  return (
    <>
      <Pane className="w-[240px] shrink-0">
        <nav className="flex flex-col gap-0.5 p-2 pt-3">
          <h2 className="px-2.5 pb-2 font-display text-[15px] font-semibold tracking-tight">Settings</h2>
          {sections.map(([id, label]) => (
            <a
              key={id}
              href={`#${id}`}
              onClick={(e) => {
                e.preventDefault();
                setCurrent(id);
                document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
              className={cn(
                "rounded-[10px] px-2.5 py-1.5 text-[14px]",
                current === id ? "bg-surface-2 text-fg" : "text-muted hover:bg-hover hover:text-fg",
              )}
            >
              {label}
            </a>
          ))}
        </nav>
      </Pane>
      <Pane className="min-w-0 flex-1">
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-2xl flex-col gap-10 px-8 py-8">
            <AccountSection />
            <RecoverySection />
            <DevicesSection />
            <NodeSection />
            <ConnectionSection />
            <BackupsSection />
            <MediaSection />
            <AppearanceSection />
            <AboutSection />
          </div>
        </div>
      </Pane>
    </>
  );
}

function Section({ id, title, description, children }: { id: string; title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-8">
      <h3 className="font-display text-xl font-semibold tracking-tight">{title}</h3>
      {description && <p className="mt-1 text-muted">{description}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Row({ title, detail, children }: { title: ReactNode; detail?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-4 border-b border-line py-3 last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="font-medium">{title}</div>
        {detail && <div className="mt-0.5 text-[13px] text-faint">{detail}</div>}
      </div>
      {children}
    </div>
  );
}

function useSetting() {
  const settings = useAppState().data?.settings;
  const update = useUpdateSettings();
  return [settings, (patch: Partial<Settings>) => settings && update.mutate({ ...settings, ...patch })] as const;
}

function AccountSection() {
  const profile = useAppState().data?.profile;
  const update = useUpdateProfile();
  const [name, setName] = useState(profile?.name ?? "");
  const [details, setDetails] = useState(false);
  useEffect(() => setName(profile?.name ?? ""), [profile?.name]);
  if (!profile) return null;

  return (
    <Section id="account" title="Your account" description="No email or phone number. Your account is a key on your devices.">
      <div className="flex items-start gap-5">
        <Avatar name={name || profile.name} color={profile.color} size="xl" />
        <div className="flex flex-1 flex-col gap-3">
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              update.mutate({ name, color: profile.color });
            }}
          >
            <Field label="Name" className="flex-1">
              <Input maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Button type="submit" disabled={!name.trim() || name === profile.name}>
              Save
            </Button>
          </form>
          <div className="flex gap-2">
            {AVATAR_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={`Colour ${c}`}
                aria-pressed={c === profile.color}
                onClick={() => update.mutate({ name: profile.name, color: c })}
                className={cn("size-6 rounded-[8px] ring-offset-2 ring-offset-pane", c === profile.color && "ring-2 ring-fg")}
                style={{ background: c }}
              />
            ))}
          </div>
          <Button variant="link" className="w-fit text-[13px]" onClick={() => setDetails((d) => !d)}>
            {details ? "Hide details" : "Show details"}
          </Button>
          {details && (
            <div className="rounded-lg border border-line bg-surface p-3 text-[12.5px]">
              <div className="text-faint">Identity key</div>
              <code data-selectable className="font-mono break-all text-muted">
                {profile.identityId}
              </code>
            </div>
          )}
        </div>
      </div>
    </Section>
  );
}

function RecoverySection() {
  const profile = useAppState().data?.profile;
  const [show, setShow] = useState(false);
  const words = useRecoveryWords(show);
  const open = useUi((s) => s.open);
  if (!profile) return null;
  return (
    <Section
      id="recovery"
      title="Recovery words"
      description="The only way back into your account if you lose your devices. With them, any backup brings everything back."
    >
      <div className="flex items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3">
        <KeyRound className={cn("size-4", profile.recoverySaved ? "text-success" : "text-warning")} />
        <p className="flex-1">{profile.recoverySaved ? "You've saved your recovery words." : "You haven't saved your recovery words yet."}</p>
        {!profile.recoverySaved && (
          <Button size="sm" variant="primary" onClick={() => open("recovery")}>
            Save now
          </Button>
        )}
        <Button size="sm" onClick={() => setShow((s) => !s)}>
          {show ? "Hide words" : "Show words"}
        </Button>
      </div>
      {show && words.data && (
        <div className="mt-4 flex flex-col gap-4">
          <WordsGrid words={words.data} />
          <SaveWordsActions words={words.data} />
        </div>
      )}
    </Section>
  );
}

function DevicesSection() {
  return (
    <Section id="devices" title="Devices" description="Your devices stay in step with each other: chats, contacts and settings.">
      <div className="rounded-xl border border-line px-4">
        <Row title={<span className="flex items-center gap-2"><Laptop className="size-4 text-muted" /> This device</span>} detail="Added when you set up your account">
          <span className="flex items-center gap-1.5 text-[13px] text-muted">
            <StatusDot state="ok" /> Online
          </span>
        </Row>
      </div>
      <Button className="mt-3" disabled title="Arrives in a later update">
        <Smartphone /> Add a device
      </Button>
      <p className="mt-2 text-[13px] text-faint">Linking a device by QR code arrives in a later update.</p>
    </Section>
  );
}

function NodeSection() {
  const [s, set] = useSetting();
  const nodes = usePersonalNodes().data ?? [];
  const pair = usePairNode();
  const remove = useRemoveNode();
  const [link, setLink] = useState("");
  if (!s) return null;
  return (
    <Section
      id="node"
      title="Personal node"
      description="A machine that stays on and holds your messages while you're away, so friends can message you even when this app is closed. It can't read them."
    >
      {nodes.length > 0 && (
        <div className="mb-4 rounded-xl border border-line px-4">
          {nodes.map((n) => (
            <Row
              key={n.id}
              title={
                <span className="flex items-center gap-2">
                  <StatusDot state={n.online ? "ok" : "warning"} />
                  <span className="font-mono text-[13px]">{n.id.slice(0, 12)}…</span>
                </span>
              }
              detail={
                n.online
                  ? "Online. Holding your messages while you're away."
                  : n.lastSeen
                    ? `Last reached ${new Date(n.lastSeen).toLocaleString()}.`
                    : "Not reached yet."
              }
            >
              <Button size="sm" variant="ghost" onClick={() => remove.mutate(n.id)}>
                Remove
              </Button>
            </Row>
          ))}
        </div>
      )}
      <form
        className="flex flex-col gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await pair.mutateAsync(link.trim());
            setLink("");
          } catch {
            // Shown below.
          }
        }}
      >
        <Field
          label={nodes.length ? "Add another" : "Add your personal node"}
          hint="On the machine, run selfchat-server pair, then paste the link it shows."
          error={pair.error ? errorMessage(pair.error) : undefined}
        >
          <div className="flex gap-2">
            <Input
              placeholder="selfchat://pair/…"
              className="font-mono text-[13px]"
              value={link}
              onChange={(e) => setLink(e.target.value)}
            />
            <Button variant="primary" type="submit" disabled={!link.trim() || pair.isPending}>
              {pair.isPending ? "Pairing…" : "Pair"}
            </Button>
          </div>
        </Field>
      </form>
      <div className="mt-4 rounded-xl border border-line px-4">
        <Row
          title="Use this PC as my personal node"
          detail="Runs in the background and starts with your computer. Arrives in a later update."
        >
          <Switch label="Use this PC as my personal node" checked={s.personalNode} disabled onCheckedChange={(v) => set({ personalNode: v })} />
        </Row>
      </div>
    </Section>
  );
}

const dot: Record<CheckState, DotState> = { ok: "ok", warning: "warning", problem: "problem", notYet: "idle" };

function ConnectionSection() {
  const check = useConnectionCheck();
  return (
    <Section id="connection" title="Connection check" description="What works right now, in plain words.">
      <div className="rounded-xl border border-line px-4">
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
              <Button size="sm" onClick={() => document.getElementById("node")?.scrollIntoView({ behavior: "smooth" })}>
                {item.fix}
              </Button>
            )}
            {item.state === "notYet" && <span className="text-[12px] text-faint">Coming soon</span>}
          </Row>
        ))}
      </div>
      <Button className="mt-3" size="sm" variant="ghost" onClick={() => check.refetch()} disabled={check.isFetching}>
        <RefreshCw className={cn(check.isFetching && "animate-spin")} /> Check again
      </Button>
    </Section>
  );
}

function BackupsSection() {
  const [note, setNote] = useState<string | null>(null);
  return (
    <Section
      id="backups"
      title="Backups"
      description="A backup file holds your chats and contacts, locked with your recovery words. Without the words, nobody can open it."
    >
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
      <p className="mt-2 text-[13px] text-faint">Automatic backups to your personal node arrive with personal nodes.</p>
    </Section>
  );
}

function MediaSection() {
  const [s, set] = useSetting();
  if (!s) return null;
  const select = "h-9 rounded-[10px] border border-line bg-surface px-2.5 text-fg outline-none";
  return (
    <Section id="media" title="Photos and videos" description="Applies when photos and files arrive in a later update.">
      <div className="rounded-xl border border-line px-4">
        <Row title="Photo size" detail="Photos are resized and location data is removed, unless you pick Send original.">
          <select className={select} value={s.photoMaxPx} onChange={(e) => set({ photoMaxPx: Number(e.target.value) })}>
            <option value={1600}>1,600 px</option>
            <option value={2560}>2,560 px</option>
            <option value={4096}>4,096 px</option>
          </select>
        </Row>
        <Row title="Download videos and files automatically" detail="Photos always download. Larger files wait for a tap.">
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

function AppearanceSection() {
  const [s, set] = useSetting();
  if (!s) return null;
  const options: { id: Theme; label: string; icon: ReactNode }[] = [
    { id: "graphite", label: "Graphite", icon: <Moon /> },
    { id: "paper", label: "Paper", icon: <Sun /> },
    { id: "system", label: "Match system", icon: <Monitor /> },
  ];
  return (
    <Section id="appearance" title="Appearance">
      <div className="grid grid-cols-3 gap-2">
        {options.map((o) => (
          <button
            key={o.id}
            type="button"
            aria-pressed={s.theme === o.id}
            onClick={() => set({ theme: o.id })}
            className={cn(
              "flex items-center gap-2 rounded-xl border px-3.5 py-3 [&_svg]:size-4",
              s.theme === o.id ? "border-volt bg-volt-soft" : "border-line hover:bg-hover",
            )}
          >
            {o.icon} {o.label}
          </button>
        ))}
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
          ? `selfchat ${next} is ready. Restart to install it, or it installs next time you open selfchat.`
          : phase === "installing"
            ? "Installing and restarting…"
            : phase === "upToDate"
              ? `You have the latest version.${checked}`
              : phase === "error"
                ? `The update didn't finish: ${error}`
                : `Checks when it opens and every 30 minutes, and downloads updates in the background.${checked}`;
  return (
    <Section
      id="about"
      title="About and updates"
      description="selfchat keeps itself up to date. Every update is signed, and this app checks the signature before installing."
    >
      <div className="rounded-xl border border-line px-4">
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
