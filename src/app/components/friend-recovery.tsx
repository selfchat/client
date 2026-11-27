/**
 * Friend recovery: friends you trust each keep a piece of your recovery
 * words, and enough of them together can help you back in.
 *
 * - `ChooseFriendsDialog`: pick the friends and how many are needed
 *   (Settings › Recovery words).
 * - `HelpFriendDialog`: open a friend's help link, compare the code with
 *   them, and send the piece you keep for them.
 * - `AskFriendsDialog`: on a new device, ask friends for help and get your
 *   recovery words back (the restore screen).
 */
import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Loader2, ShieldCheck, Users } from "@selfchat/ui/icons";
import { QRCodeSVG } from "qrcode.react";
import { Avatar, Button, Checkbox, Dialog, Field, Select, Textarea, cn, slide, Shimmer } from "@selfchat/ui";
import { api, errorMessage, type HelpCheck, type HelpStatus } from "../core/api";
import { useContacts } from "../core/queries";
import { DocsLink } from "./docs-link";

export function useFriendRecovery() {
  return useQuery({ queryKey: ["friend-recovery"], queryFn: () => api.friendRecovery() });
}

export function useHeldShares() {
  return useQuery({ queryKey: ["held-shares"], queryFn: () => api.heldShares() });
}

/** "Bob", "Bob and Carol", "Bob, Carol and Dave". */
export function namesList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function ChooseFriendsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const current = useFriendRecovery().data;
  const contacts = (useContacts().data ?? []).filter((c) => c.friend);
  const qc = useQueryClient();
  const [picked, setPicked] = useState<string[]>([]);
  const [needed, setNeeded] = useState(2);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Start from who holds a piece now.
  useEffect(() => {
    if (!open) return;
    setPicked(current?.friends.map((f) => f.identityId) ?? []);
    setNeeded(current?.on ? current.needed : 2);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const max = Math.max(picked.length, 2);
  const neededNow = Math.min(Math.max(needed, 2), max);
  const ok = picked.length >= 2 && picked.length <= 10 && neededNow <= picked.length;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.setFriendRecovery(picked, neededNow);
      await qc.invalidateQueries({ queryKey: ["friend-recovery"] });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={() => !busy && onClose()}
      title="Choose friends who can help"
      description="Each keeps a piece of your recovery words. No one of them can open your account."
    >
      <div className="text-left">
        {contacts.length < 2 ? (
          <p className="text-[13.5px] text-muted">You need at least two friends on selfchat to use friend recovery.</p>
        ) : (
          <ul className="-mx-1 flex max-h-64 flex-col overflow-y-auto">
            {contacts.map((c) => {
              const on = picked.includes(c.identityId);
              return (
                <li key={c.identityId}>
                  <label className="flex cursor-pointer items-center gap-3 rounded-lg px-1 py-1.5 hover:bg-hover">
                    <Checkbox
                      checked={on}
                      disabled={!on && picked.length >= 10}
                      onCheckedChange={(v) =>
                        setPicked((p) => (v === true ? [...p, c.identityId] : p.filter((x) => x !== c.identityId)))
                      }
                    />
                    <Avatar name={c.name} color={c.color} src={c.avatar} size="sm" />
                    <span className="min-w-0 flex-1 truncate text-[13.5px]">{c.name}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        <div className="mt-4 flex items-center justify-between gap-4 border-t border-line pt-4">
          <div className="min-w-0">
            <p className="text-[13.5px] font-medium">Friends needed to help</p>
            <p className="text-[12.5px] text-faint">
              {picked.length >= 2 ? `Any ${neededNow} of the ${picked.length} you chose.` : "Choose at least two friends."}
            </p>
          </div>
          <Select
            label="Friends needed to help"
            size="sm"
            value={neededNow}
            disabled={picked.length < 2}
            onChange={setNeeded}
            options={Array.from({ length: max - 1 }, (_, i) => ({ value: i + 2, label: `${i + 2}` }))}
          />
        </div>
        <p className="mt-3 text-[12.5px] text-faint">
          Pick friends who don't all know each other well, and whom you can reach on a call or in person.
        </p>
        <DocsLink path="privacy-and-safety/recovery-words#friends-who-can-help" className="mt-2">
          How friend recovery works
        </DocsLink>
        {error && (
          <p role="alert" className="mt-3 text-[13px] text-danger">
            {error}
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={!ok || busy}>
            {busy ? "Sending pieces…" : "Save"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

export function HelpFriendDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [link, setLink] = useState("");
  const [check, setCheck] = useState<HelpCheck | null>(null);
  const [who, setWho] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setLink("");
    setCheck(null);
    setWho(null);
    setSent(false);
    setError(null);
  }, [open]);

  const read = async () => {
    setBusy(true);
    setError(null);
    try {
      const c = await api.checkHelpLink(link);
      setCheck(c);
      setWho(c.people.length === 1 ? c.people[0]!.identityId : null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    if (!who) return;
    setBusy(true);
    setError(null);
    try {
      await api.helpFriend(link, who);
      setSent(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const name = check?.people.find((p) => p.identityId === who)?.name;
  const step = sent ? "sent" : check ? "check" : "link";

  return (
    <Dialog
      open={open}
      onClose={() => !busy && onClose()}
      title="Help a friend get back in"
      description="Only help if you're sure it's them: compare the help code on a call or in person."
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={step} {...slide} className="text-left">
          {step === "link" && (
            <>
              <DocsLink path="privacy-and-safety/recovery-words#when-a-friend-asks-you-for-help" className="mb-3">
                How helping a friend works
              </DocsLink>
              <Field label="Help link" hint="Your friend's new device shows it, starting with selfchat://help/">
                <Textarea
                  autoFocus
                  spellCheck={false}
                  className="min-h-20 font-mono text-[12.5px]"
                  placeholder="selfchat://help/…"
                  value={link}
                  onChange={(e) => setLink(e.target.value)}
                />
              </Field>
              {error && (
                <p role="alert" className="mt-3 text-[13px] text-danger">
                  {error}
                </p>
              )}
              <div className="mt-5 flex justify-end gap-2">
                <Button variant="ghost" onClick={onClose} disabled={busy}>
                  Cancel
                </Button>
                <Button variant="primary" onClick={() => void read()} disabled={!link.trim() || busy}>
                  Next
                </Button>
              </div>
            </>
          )}
          {step === "check" && check && (
            <>
              <p className="text-[13.5px] text-muted">Ask your friend to read out the help code on their new device. It must match this one.</p>
              <p className="my-4 rounded-xl border border-line bg-surface-2 py-3 text-center font-mono text-xl tracking-widest text-fg">
                {check.code}
              </p>
              {check.people.length > 1 && (
                <fieldset>
                  <legend className="mb-2 text-[13px] font-medium text-muted">Who is asking?</legend>
                  <div className="flex flex-col gap-1.5">
                    {check.people.map((p) => (
                      <button
                        key={p.identityId}
                        type="button"
                        onClick={() => setWho(p.identityId)}
                        aria-pressed={who === p.identityId}
                        className={cn(
                          "flex items-center gap-3 rounded-xl border px-3 py-2 text-left",
                          who === p.identityId ? "border-volt bg-volt-soft" : "border-line hover:bg-hover",
                        )}
                      >
                        <Avatar name={p.name} color={p.color} src={p.avatar} size="sm" />
                        <span className="text-[13.5px] font-medium">{p.name}</span>
                      </button>
                    ))}
                  </div>
                </fieldset>
              )}
              {error && (
                <p role="alert" className="mt-3 text-[13px] text-danger">
                  {error}
                </p>
              )}
              <div className="mt-5 flex justify-end gap-2">
                <Button variant="ghost" onClick={onClose} disabled={busy}>
                  The code doesn't match
                </Button>
                <Button variant="primary" onClick={() => void send()} disabled={!who || busy}>
                  {busy ? "Sending…" : name ? `It matches: help ${name}` : "It matches: send my piece"}
                </Button>
              </div>
            </>
          )}
          {step === "sent" && (
            <div className="flex flex-col items-center gap-3 py-2 text-center">
              <span className="flex size-11 items-center justify-center rounded-full bg-success/15 text-success">
                <Check className="size-5" />
              </span>
              <p className="text-[13.5px] text-muted">
                Your piece reached {name ?? "your friend"}'s new device. Once enough friends help, they're back in.
              </p>
              <Button variant="primary" className="mt-2" onClick={onClose}>
                Done
              </Button>
            </div>
          )}
        </motion.div>
      </AnimatePresence>
    </Dialog>
  );
}

/** On a new device: asks friends for help, then hands back the words. */
export function AskFriendsDialog({ open, onClose, onWords }: { open: boolean; onClose: () => void; onWords: (words: string[]) => void }) {
  const [status, setStatus] = useState<HelpStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    let stop = false;
    setError(null);
    void api
      .startHelp()
      .then((s) => !stop && setStatus(s))
      .catch((e) => !stop && setError(errorMessage(e)));
    const timer = setInterval(() => {
      void api.helpStatus().then(async (s) => {
        if (stop || !s) return;
        setStatus(s);
        if (s.done) {
          const words = await api.helpWords();
          if (words && !stop) onWords(words);
        }
      });
    }, 1000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const cancel = () => {
    void api.stopHelp();
    setStatus(null);
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={cancel}
      title="Ask friends for help"
      description="Friends who keep a piece of your recovery words can bring them back to this device."
    >
      <div className="text-left">
        {error ? (
          <p role="alert" className="text-[13px] text-danger">
            {error}
          </p>
        ) : !status ? (
          <p className="flex items-center gap-2 text-[13.5px] text-muted">
            <Loader2 className="size-4 animate-spin" /> Getting ready…
          </p>
        ) : (
          <>
            <DocsLink path="privacy-and-safety/recovery-words#without-your-words-ask-friends-for-help" className="mb-3">
              How asking friends for help works
            </DocsLink>
            <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-[13.5px] text-muted">
              <li>Send this link to the friends you chose, any way you like.</li>
              <li>Call them or meet them, and read out the help code below. They help only if it matches.</li>
              <li>Keep this window open until enough of them have helped.</li>
            </ol>
            <div className="mt-4 flex items-start gap-4">
              <span className="shrink-0 rounded-xl bg-white p-2">
                <QRCodeSVG value={status.link} size={104} level="M" bgColor="#ffffff" fgColor="#141514" title="Help link" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[12px] font-medium tracking-wide text-muted uppercase">Help code</p>
                <p className="font-mono text-xl tracking-widest text-fg">{status.code}</p>
                <Button
                  size="sm"
                  className="mt-3"
                  onClick={() => {
                    void navigator.clipboard.writeText(status.link);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }}
                >
                  {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy help link"}
                </Button>
              </div>
            </div>
            <p className="mt-4 flex items-center gap-2 rounded-xl border border-line bg-surface-2 px-3.5 py-2.5 text-[13px] text-fg">
              {status.done ? <ShieldCheck className="size-4 text-success" /> : <Users className="size-4 text-muted" />}
              <Shimmer active={!status.done}>
                {status.done
                  ? "Enough friends helped. Your recovery words are back."
                  : status.helped === 0
                    ? "Waiting for your friends…"
                    : `${status.helped} of ${status.needed ?? "?"} friends have helped.`}
              </Shimmer>
            </p>
          </>
        )}
        <div className="mt-5 flex justify-end">
          <Button variant="ghost" onClick={cancel}>
            Cancel
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
