import { useQuery, useQueryClient } from "@tanstack/react-query";
import { formatSize } from "../../lib/images";
import { useEffect, useState, type ReactNode } from "react";
import { createFileRoute, useLocation } from "@tanstack/react-router";
import { Camera, Download, KeyRound, Laptop, Monitor, Moon, RefreshCw, Server, Smartphone, Sun, Users, Volume2 } from "lucide-react";
import { Avatar, Button, Field, Input, Pane, StatusDot, Switch, cn, type DotState } from "@selfchat/ui";
import { AVATAR_COLORS, api, errorMessage, type CheckState, type Settings, type Theme } from "../../core/api";
import {
  useAppState,
  useBlocked,
  useConnectionCheck,
  useDevices,
  useLinkDevice,
  useNetworkStatus,
  usePairNode,
  usePersonalNodes,
  useRemoveDevice,
  useRemoveNode,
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

export const Route = createFileRoute("/_app/settings")({
  component: SettingsScreen,
});

const sections = [
  ["profile", "Profile"],
  ["recovery", "Recovery words"],
  ["devices", "Your devices"],
  ["node", "Mailbox"],
  ["connection", "Connection check"],
  ["backups", "Backups"],
  ["blocked", "Blocked people"],
  ["background", "Running in the background"],
  ["sounds", "Sounds"],
  ["media", "Files"],
  ["storage", "Storage"],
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
            <ProfileSection />
            <RecoverySection />
            <DevicesSection />
            <NodeSection />
            <ConnectionSection />
            <BackupsSection />
            <BlockedSection />
            <BackgroundSection />
            <SoundsSection />
            <MediaSection />
            <StorageSection />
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

function ProfileSection() {
  const profile = useAppState().data?.profile;
  const update = useUpdateProfile();
  const setAvatar = useSetAvatar();
  const [picError, setPicError] = useState<string | null>(null);
  const [name, setName] = useState(profile?.name ?? "");
  const [details, setDetails] = useState(false);
  useEffect(() => setName(profile?.name ?? ""), [profile?.name]);
  if (!profile) return null;

  return (
    <Section id="profile" title="Profile" description="Your name, colour and picture, as friends see them. No email or phone number: your account is a key on your devices.">
      <div className="flex items-start gap-5">
        <div className="flex flex-col items-center gap-1.5">
          <label className="group relative cursor-pointer" data-tooltip="Change your picture">
            <Avatar name={name || profile.name} color={profile.color} src={profile.avatar} size="xl" />
            <span className="absolute inset-0 flex items-center justify-center rounded-[27px] bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100">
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
          {profile.avatar ? (
            <Button variant="link" className="text-[12px]" onClick={() => setAvatar.mutate(null)}>
              Remove
            </Button>
          ) : (
            <span className="text-[12px] text-faint">Add a picture</span>
          )}
        </div>
        <div className="flex flex-1 flex-col gap-3">
          {picError && <p className="text-[13px] text-danger">{picError}</p>}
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
  const devices = useDevices().data ?? [];
  const link = useLinkDevice();
  const remove = useRemoveDevice();
  const [adding, setAdding] = useState(false);
  const [code, setCode] = useState("");
  const [added, setAdded] = useState<string | null>(null);
  return (
    <Section
      id="devices"
      title="Your devices"
      description="Use selfchat on as many devices as you like. Each one has all your friends, chats and history, and stays in step with the others."
    >
      <div className="rounded-xl border border-line px-4">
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
                ? "You're using it now."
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
                  if (confirm(`Remove ${d.name}? It stops getting your messages. To use it again, add it again.`))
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

function NodeSection() {
  const [s] = useSetting();
  const nodes = usePersonalNodes().data ?? [];
  const pair = usePairNode();
  const remove = useRemoveNode();
  const mailbox = useSetMailbox();
  const [link, setLink] = useState("");
  const [showPair, setShowPair] = useState(false);
  if (!s) return null;
  return (
    <Section
      id="node"
      title="Mailbox"
      description="Your devices pass messages straight to each other. A mailbox catches messages while they're switched off, so nothing waits on your phone being on."
    >
      <div className="rounded-xl border border-line px-4">
        <Row
          title="Built-in mailbox"
          detail="While this computer is on, it holds messages for your other devices and lets friends start chats with you while they're offline. It can't read anything."
        >
          <Switch
            label="Built-in mailbox"
            checked={s.personalNode}
            disabled={mailbox.isPending}
            onCheckedChange={(v) => mailbox.mutate(v)}
          />
        </Row>
      </div>
      {mailbox.error && <p className="mt-2 text-[13px] text-danger">{errorMessage(mailbox.error)}</p>}

      {nodes.length > 0 && (
        <>
          <h4 className="mt-6 mb-2 text-[13px] font-medium text-muted">Mailboxes in use</h4>
          <div className="rounded-xl border border-line px-4">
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
        </>
      )}

      <div className="mt-6 grid gap-3 sm:grid-cols-2">
        <Explainer
          icon={<Server className="size-4" />}
          title="A server that's always on"
          body="Run selfchat-server on a home server, NAS or VPS (one Docker command). Same mailbox, but it never sleeps. Only for you; it can't read your messages."
        />
        <Explainer
          icon={<Users className="size-4" />}
          title="Community servers"
          body="Shared spaces with channels, run by whoever hosts them. Join one to talk with a group. Your direct messages don't go through them."
        />
      </div>

      {showPair ? (
        <form
          className="mt-4 flex flex-col gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await pair.mutateAsync(link.trim());
              setLink("");
              setShowPair(false);
            } catch {
              // Shown below.
            }
          }}
        >
          <Field
            label="Pairing link"
            hint="On the server, run selfchat-server pair, then paste the link it shows."
            error={pair.error ? errorMessage(pair.error) : undefined}
          >
            <div className="flex gap-2">
              <Input
                autoFocus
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
      ) : (
        <Button className="mt-4" onClick={() => setShowPair(true)}>
          <Server /> Add a server that's always on
        </Button>
      )}
    </Section>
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
    <Section id="blocked" title="Blocked people" description="People you block can't message you or see your status. They aren't told.">
      {blocked.length === 0 ? (
        <p className="text-[13px] text-faint">You haven't blocked anyone. Block someone from their chat, or by right-clicking them.</p>
      ) : (
        <div className="rounded-xl border border-line px-4">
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
  const nodes = usePersonalNodes().data ?? [];
  const last = useQuery({ queryKey: ["last-backup"], queryFn: () => api.lastMailboxBackup(), refetchInterval: 5000 });
  const [asked, setAsked] = useState(false);
  return (
    <Section
      id="backups"
      title="Backups"
      description="Your chats and contacts, locked with your recovery words. Without the words, nobody can open a backup."
    >
      <div className="mb-3 rounded-xl border border-line px-4">
        <Row
          title="Back up to your mailbox every day"
          detail={
            nodes.length === 0
              ? "Turn on a mailbox first (Settings > Mailbox). With one, a new device restores from just your recovery words."
              : last.data
                ? `Last backup ${new Date(last.data).toLocaleString()}.`
                : "No backup yet."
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

function BackgroundSection() {
  const [s, set] = useSetting();
  const qc = useQueryClient();
  const login = useQuery({ queryKey: ["start-at-login"], queryFn: () => api.startAtLogin() });
  const [error, setError] = useState<string | null>(null);
  const nodes = usePersonalNodes().data ?? [];
  const mailboxOn = s?.personalNode || nodes.length > 0;
  if (!s) return null;
  return (
    <Section
      id="background"
      title="Running in the background"
      description="While selfchat runs, messages reach you and your mailbox keeps working, even with the window closed. Quit from the selfchat icon in the tray (the menu bar on a Mac)."
    >
      <div className="rounded-xl border border-line px-4">
        <Row
          title="Keep running when you close the window"
          detail={
            s.closeToTray
              ? "Closing the window leaves selfchat in the tray."
              : mailboxOn
                ? "Closing the window quits selfchat, and your mailbox stops until you open it again."
                : "Closing the window quits selfchat."
          }
        >
          <Switch label="Keep running when you close the window" checked={s.closeToTray} onCheckedChange={(v) => set({ closeToTray: v })} />
        </Row>
        <Row title="Start when you sign in to this computer" detail={error ?? "selfchat opens quietly in the tray, without a window."}>
          <Switch
            label="Start when you sign in to this computer"
            checked={login.data ?? false}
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
      description="Played by selfchat whether it's open, behind other windows or minimised. In the background you also get a system notification, without a second sound. Do not disturb silences everything."
    >
      <div className="rounded-xl border border-line px-4">
        <Row title="New messages" detail="A soft chime for every new message, except in the chat you're reading.">
          <Button size="sm" variant="ghost" onClick={() => playRaw("message", s.soundVolume)}>
            <Volume2 /> Play
          </Button>
          <Switch label="New messages" checked={s.soundMessages} onCheckedChange={(v) => set({ soundMessages: v })} />
        </Row>
        <Row title="Sending" detail="A quiet blip when you send.">
          <Button size="sm" variant="ghost" onClick={() => playRaw("sent", s.soundVolume)}>
            <Volume2 /> Play
          </Button>
          <Switch label="Sending" checked={s.soundSent} onCheckedChange={(v) => set({ soundSent: v })} />
        </Row>
        <Row title="Volume">
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            aria-label="Volume"
            value={s.soundVolume}
            onChange={(e) => set({ soundVolume: Number(e.target.value) })}
            onPointerUp={() => playRaw("message", s.soundVolume)}
            className="w-40 accent-[var(--color-volt)]"
          />
        </Row>
      </div>
    </Section>
  );
}

function StorageSection() {
  const qc = useQueryClient();
  const info = useQuery({ queryKey: ["storage"], queryFn: () => api.storageInfo() });
  const [freed, setFreed] = useState<number | null>(null);
  const d = info.data;
  return (
    <Section id="storage" title="Storage" description="Space files take on this device. Your messages themselves take very little.">
      <div className="rounded-xl border border-line px-4">
        <Row title="Files you sent" detail="Kept so friends can fetch them from you.">
          <span className="text-[13px] text-muted">{d ? formatSize(d.sentBytes) : "…"}</span>
        </Row>
        <Row title="Files you received" detail="Clearing them frees the space; open one to download it again.">
          <span className="text-[13px] text-muted">{d ? formatSize(d.receivedBytes) : "…"}</span>
          <Button
            size="sm"
            disabled={!d || d.receivedBytes === 0}
            onClick={async () => {
              if (!confirm("Clear files friends sent you from this device? You can download them again from the chat.")) return;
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
  const select = "h-9 rounded-[10px] border border-line bg-surface px-2.5 text-fg outline-none";
  return (
    <Section
      id="media"
      title="Files"
      description="Up to 100 MB each, end-to-end encrypted. Friends' devices fetch them from yours, or from your mailbox while you're offline."
    >
      <div className="rounded-xl border border-line px-4">
        <Row title="Photo size" detail="Photos are shrunk to this and their location and camera details removed, unless you tick Original quality when sending.">
          <select className={select} value={s.photoMaxPx} onChange={(e) => set({ photoMaxPx: Number(e.target.value) })}>
            <option value={1600}>1,600 px</option>
            <option value={2560}>2,560 px</option>
            <option value={4096}>4,096 px</option>
          </select>
        </Row>
        <Row
          title="Download files automatically"
          detail="Pictures and videos up to 50 MB always download. Bigger files wait for you to click Download."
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
