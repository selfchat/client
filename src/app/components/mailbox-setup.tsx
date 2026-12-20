/**
 * Settings › Mailbox › Add a mailbox server: a command to paste on
 * the server, holding a setup token. The server checks in with this device
 * and pairs by itself, so nobody has to scan a QR code or copy a link back.
 * A server that's already running is added by scanning the QR code it
 * prints (`selfchat-server pair`, or its logs) or pasting that link. Either
 * way, the last step names it, with a name already suggested.
 */
import { SettingsField as Field } from "./settings-ui";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { Camera, Check, ChevronRight, Copy, Server } from "@selfchat/ui/icons";
import { Button, Input, Spinner, StatusDot, cn, collapse, fade, spring, Shimmer } from "@selfchat/ui";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, errorMessage } from "../core/api";
import { SETUP_GUIDE_URL, setupCommand, type SetupWay } from "../lib/mailbox-setup-commands";
import { qk, useMailboxes, usePairMailboxServer } from "../core/queries";
import { QrScanner } from "./qr-scanner";
import type { Mailbox } from "../core/api";

const ways: { id: SetupWay; label: string }[] = [
  { id: "docker", label: "Docker" },
  { id: "compose", label: "Docker Compose" },
  { id: "linux", label: "Raspberry Pi or Linux" },
];

/** A name to start from: the one the server has, or one not used yet. */
export function suggestedName(id: string, nodes: Mailbox[]) {
  const node = nodes.find((n) => n.id === id);
  if (node?.name) return node.name;
  const taken = new Set(nodes.filter((n) => n.id !== id).map((n) => n.name?.toLowerCase()));
  if (!taken.has("home server")) return "Home server";
  for (let i = 2; ; i++) if (!taken.has(`mailbox server ${i}`)) return `Mailbox server ${i}`;
}

const hint: Record<SetupWay, string> = {
  docker: "Run this on the server. It starts your mailbox and keeps it running after restarts.",
  compose: "Save this as docker-compose.yml on the server, then run docker compose up -d.",
  linux: "Run this on the server. It installs selfchat-server and starts it as a service.",
};

export function AddServer({ onClose, link }: { onClose: () => void; link?: string }) {
  const qc = useQueryClient();
  const [way, setWay] = useState<SetupWay>("docker");
  // "It's already running": scan or paste its pairing link instead.
  const [running, setRunning] = useState(!!link);
  // Paired with its link: named next, like a server that checked in.
  const [linked, setLinked] = useState<string | null>(null);
  const start = useMutation({ mutationFn: () => api.startMailboxSetup() });
  const state = useQuery({
    queryKey: ["mailbox-setup"],
    queryFn: () => api.mailboxSetupState(),
    refetchInterval: (q) => (q.state.data?.paired ? false : 2000),
  });
  const paired = state.data?.paired ?? linked;

  useEffect(() => {
    start.mutate();
    // Once, when the panel opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (paired) {
      void qc.invalidateQueries({ queryKey: ["mailbox-servers"] });
      void qc.invalidateQueries({ queryKey: qk.check });
    }
  }, [paired, qc]);

  const cancel = async () => {
    await api.cancelMailboxSetup().catch(() => {});
    qc.removeQueries({ queryKey: ["mailbox-setup"] });
    onClose();
  };

  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-surface">
      <div className="flex items-center gap-3 border-b border-line px-5 py-4">
        <span className="flex size-9 items-center justify-center rounded-xl bg-volt-soft text-volt-text">
          <Server className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="font-medium">Add a mailbox server</div>
          <div className="text-[13px] text-faint">On a home server, a NAS, a Raspberry Pi or a rented server. It's on all the time, and it can't read your messages.</div>
        </div>
      </div>

      <AnimatePresence mode="wait" initial={false}>
        {paired ? (
          <motion.div key="done" {...fade}>
            <Connected id={paired} onDone={() => {
              qc.removeQueries({ queryKey: ["mailbox-setup"] });
              onClose();
            }} />
          </motion.div>
        ) : (
          <motion.div key="setup" {...fade} className="flex flex-col gap-4 px-5 py-4">
            {running ? (
              <PairWithLink start={link} onPaired={setLinked} onBack={() => setRunning(false)} />
            ) : (
            <>
            <div role="tablist" aria-label="Where it runs" className="flex flex-wrap gap-1 rounded-xl bg-surface-2 p-1">
              {ways.map((w) => (
                <button
                  key={w.id}
                  role="tab"
                  type="button"
                  aria-selected={way === w.id}
                  onClick={() => setWay(w.id)}
                  className={cn(
                    "relative isolate rounded-lg px-3 py-1.5 text-[13px]",
                    way === w.id ? "text-fg" : "text-muted hover:text-fg",
                  )}
                >
                  {way === w.id && <motion.span layoutId="setup-way" transition={spring.snappy} className="absolute inset-0 -z-10 rounded-lg bg-surface shadow-sm" />}
                  {w.label}
                </button>
              ))}
            </div>

            {start.data ? (
              <>
                <p className="text-[13px] text-muted">{hint[way]}</p>
                <CopyBlock text={setupCommand(way, start.data.token)} />
                <div className="flex items-center gap-3 rounded-xl border border-line px-4 py-3">
                  <Spinner />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">
                      <Shimmer>Waiting for your server…</Shimmer>
                    </div>
                    <div className="text-[13px] text-faint">
                      It connects to this device by itself once it starts. The command works until{" "}
                      {new Date(start.data.expires).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}, and only once.
                    </div>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => void cancel()}>
                    Cancel
                  </Button>
                </div>
                {state.data?.error && <p className="text-[13px] text-danger">{state.data.error}</p>}
              </>
            ) : start.error ? (
              <p className="text-[13px] text-danger">{errorMessage(start.error)}</p>
            ) : (
              <div className="flex items-center gap-2 text-[13px] text-faint">
                <Spinner /> Making your command…
              </div>
            )}

            <button
              type="button"
              onClick={() => setRunning(true)}
              className="flex items-center gap-3 rounded-xl border border-line px-4 py-3 text-left hover:bg-hover"
            >
              <Camera className="size-4 shrink-0 text-muted" />
              <span className="min-w-0 flex-1">
                <span className="block font-medium">It's already running</span>
                <span className="block text-[13px] text-faint">Scan the QR code it shows, or paste its pairing link.</span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-faint" />
            </button>
            </>
            )}

            <p className="text-[12.5px] text-faint">
              New to this?{" "}
              <button type="button" className="text-volt-text underline-offset-2 hover:underline" onClick={() => void openUrl(SETUP_GUIDE_URL)}>
                Read the setup guide
              </button>{" "}
              for a Raspberry Pi, a NAS, a rented server or Docker.
            </p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/**
 * A command with a Copy button. Also used to set up a community server.
 * Lines are kept as they are (a YAML file or a command broken in the
 * middle stops working), and scroll sideways on a narrow screen; Copy sits
 * in its own bar above, never over the text.
 */
export function CopyBlock({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-ground">
      <div className="flex justify-end border-b border-line px-1.5 py-1">
        <Button
          size="sm"
          variant="ghost"
          onClick={async () => {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <pre data-selectable className="max-h-56 overflow-auto px-4 py-3 font-mono text-[12px] leading-relaxed whitespace-pre text-fg">
        {text}
      </pre>
    </div>
  );
}

/**
 * For a server that's already running: scan the QR code `selfchat-server
 * pair` shows (or the one in its logs), or paste its link. Hands over the
 * new mailbox's id, to be named next.
 */
function PairWithLink({ start = "", onPaired, onBack }: { start?: string; onPaired: (id: string) => void; onBack: () => void }) {
  const pair = usePairMailboxServer();
  const before = useMailboxes().data ?? [];
  const [link, setLink] = useState(start);
  const [scanning, setScanning] = useState(false);
  const submit = async (text: string) => {
    try {
      const after = await pair.mutateAsync(text.trim());
      const added = after.find((n) => !before.some((b) => b.id === n.id)) ?? after[after.length - 1];
      setLink("");
      if (added) onPaired(added.id);
    } catch {
      // Shown below.
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <AnimatePresence initial={false} mode="wait">
        {scanning ? (
          <motion.div key="scan" {...fade}>
            <QrScanner
              accept={(text) => text.trim().startsWith("selfchat://pair/")}
              wrong="That isn't a mailbox server's pairing code."
              onCode={(text) => {
                setScanning(false);
                void submit(text);
              }}
              onCancel={() => setScanning(false)}
            />
          </motion.div>
        ) : (
          <motion.form
            key="paste"
            {...fade}
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void submit(link);
            }}
          >
            <Field
              label="Pairing link"
              hint={
                <>
                  Run <code>selfchat-server pair</code> on the server, or find the link in its logs, and paste it here.
                </>
              }
              error={pair.error ? errorMessage(pair.error) : undefined}
            >
              <div className="flex gap-2">
                <Input autoFocus placeholder="selfchat://pair/…" className="font-mono text-[13px]" value={link} onChange={(e) => setLink(e.target.value)} />
                <Button variant="primary" type="submit" disabled={!link.trim() || pair.isPending}>
                  {pair.isPending ? "Pairing…" : "Pair"}
                </Button>
              </div>
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => setScanning(true)} disabled={pair.isPending}>
                <Camera /> Scan its code
              </Button>
              <Button size="sm" variant="ghost" onClick={onBack}>
                Set up a new one instead
              </Button>
            </div>
          </motion.form>
        )}
      </AnimatePresence>
    </div>
  );
}

/** The server checked in: offer to name it straight away. */
function Connected({ id, onDone }: { id: string; onDone: () => void }) {
  const qc = useQueryClient();
  const nodes = useMailboxes().data ?? [];
  const [name, setName] = useState<string | null>(null);
  // Filled with a suggestion as soon as the list knows the new server.
  const shown = name ?? suggestedName(id, nodes);
  const rename = useMutation({
    mutationFn: () => api.renameMailbox(id, shown.trim() || null),
    onSuccess: (nodes) => {
      qc.setQueryData(["mailbox-servers"], nodes);
      onDone();
    },
  });
  return (
    <form
      className="flex flex-col gap-4 px-5 py-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (shown.trim()) rename.mutate();
        else onDone();
      }}
    >
      <div className="flex items-center gap-3">
        <span className="flex size-9 items-center justify-center rounded-full bg-success/15 text-success">
          <Check className="size-4" />
        </span>
        <div>
          <div className="flex items-center gap-2 font-medium">
            <StatusDot state="ok" /> Connected
          </div>
          <div className="text-[13px] text-faint">Your mailbox server holds your messages from now on, even while your devices are off.</div>
        </div>
      </div>
      <motion.div {...collapse} className="overflow-hidden">
        <Field label="Give it a name" hint="All your devices see this name. You can change it later." error={rename.error ? errorMessage(rename.error) : undefined}>
          <div className="flex gap-2">
            <Input autoFocus maxLength={64} placeholder="Home server" value={shown} onChange={(e) => setName(e.target.value)} />
            <Button variant="primary" type="submit" disabled={rename.isPending}>
              {shown.trim() ? "Save" : "Skip"}
            </Button>
          </div>
        </Field>
      </motion.div>
    </form>
  );
}
