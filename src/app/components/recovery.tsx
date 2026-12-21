import { Row, settingsList } from "./settings-ui";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { useQueryClient } from "@tanstack/react-query";
import { Ban, Check, Copy, Download, Lock, Printer, ShieldAlert } from "@selfchat/ui/icons";
import { Button, Checkbox, Dialog, Input, cn, slide } from "@selfchat/ui";
import { api, errorMessage } from "../core/api";
import { useAppState, useDevices, useRecoveryWords, useUpdateSettings } from "../core/queries";
import { DOCS_SITE } from "../lib/docs";
import { isMobileDevice } from "../lib/platform";
import { DocsLink } from "./docs-link";
import { useFriendRecovery } from "./friend-recovery";

/** Said wherever the words are shown or copied: how most people lose them. */
export const NOBODY_ASKS = "Nobody from selfchat will ever ask for these words.";

/** Your ways back in if you lose this device, and whether each is set up. */
export function useWaysBack() {
  const state = useAppState().data;
  const devices = useDevices().data;
  const friends = useFriendRecovery().data;
  const ways = {
    words: !!state?.profile?.recoverySaved,
    passwordManager: !!state?.settings.wordsInPasswordManager,
    friends: !!friends?.on,
    device: (devices ?? []).some((d) => !d.thisDevice && !d.isNew),
  };
  return { ...ways, loaded: !!state?.profile && !!devices && !!friends, any: Object.values(ways).some(Boolean) };
}

export function WordsGrid({ words, className }: { words: string[]; className?: string }) {
  return (
    <div className={className}>
      <ol data-selectable className="grid grid-cols-2 gap-1.5 min-[420px]:grid-cols-3 sm:grid-cols-4">
        {words.map((w, i) => (
          <li key={i} className="flex items-baseline gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5">
            <span className="w-4 text-right font-mono text-[11px] text-faint">{i + 1}</span>
            <span className="font-mono text-[13.5px] text-fg">{w}</span>
          </li>
        ))}
      </ol>
      <p className="mt-2.5 flex items-center gap-2 text-[13px] text-muted">
        <ShieldAlert className="size-4 shrink-0 text-warning" /> {NOBODY_ASKS}
      </p>
    </div>
  );
}

/**
 * The recovery sheet: one page with the words and what they're for, to
 * print or keep as a PDF. Hidden on screen; only this prints.
 */
function RecoverySheet({ words }: { words: string[] }) {
  const name = useAppState().data?.profile?.name;
  const rule = "1px solid #bbb";
  return createPortal(
    <div className="print-only" style={{ fontFamily: "Geist Variable, sans-serif", padding: 40, fontSize: 14, lineHeight: 1.55 }}>
      <h1 style={{ fontSize: 26, fontWeight: 600, margin: 0 }}>Recovery sheet for selfchat</h1>
      <p style={{ margin: "6px 0 24px" }}>
        {name ? `${name}'s account. ` : ""}Printed {new Date().toLocaleDateString(undefined, { dateStyle: "long" })}.
      </p>
      <ol
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(3, 1fr)",
          gridTemplateRows: "repeat(8, auto)",
          gridAutoFlow: "column",
          listStyle: "none",
          margin: 0,
          padding: 0,
          columnGap: 24,
          borderTop: rule,
          fontFamily: "Geist Mono Variable, monospace",
          fontSize: 17,
        }}
      >
        {words.map((w, i) => (
          <li key={i} style={{ display: "flex", gap: 12, padding: "7px 0", borderBottom: rule }}>
            <span style={{ width: 22, textAlign: "right", color: "#666" }}>{i + 1}</span>
            {w}
          </li>
        ))}
      </ol>
      <h2 style={{ fontSize: 17, fontWeight: 600, margin: "28px 0 4px" }}>What these words are for</h2>
      <p style={{ margin: 0, maxWidth: 560 }}>
        They bring this account back if every device is lost. Install selfchat, choose Sign in with your recovery words, and type them in this
        order.
      </p>
      <h2 style={{ fontSize: 17, fontWeight: 600, margin: "20px 0 4px" }}>Keep this page private</h2>
      <p style={{ margin: 0, maxWidth: 560 }}>
        Anyone who has these words can take over the account. {NOBODY_ASKS} If someone may have seen them, open Settings, then Recovery words,
        and replace them: this page stops working and you print a new one.
      </p>
    </div>,
    document.body,
  );
}

/** The ways to save the words on this screen, and a status line. */
export function SaveWordsActions({ words, onSaved }: { words: string[]; onSaved?: () => void }) {
  const [note, setNote] = useState<string | null>(null);
  const save = async (run: () => Promise<string | null>) => {
    try {
      const said = await run();
      if (said) setNote(said);
    } catch (e) {
      setNote(errorMessage(e));
    }
  };
  return (
    <div className="flex flex-col gap-2.5">
      <RecoverySheet words={words} />
      <div className="flex flex-wrap items-center gap-2">
        {/* Phones can't print from inside the app. */}
        {!isMobileDevice && (
          <Button
            onClick={() => {
              window.print();
              onSaved?.();
            }}
          >
            <Printer /> Save a recovery sheet
          </Button>
        )}
        <Button
          onClick={() =>
            void save(async () => {
              if (!(await api.saveRecoveryWordsAs())) return null;
              onSaved?.();
              return "Saved. Keep the file somewhere only you can reach.";
            })
          }
        >
          <Download /> Save as a file
        </Button>
        <Button onClick={() => void save(async () => (await api.copyRecoveryWords(), COPIED))}>
          <Copy /> Copy words
        </Button>
      </div>
      <p aria-live="polite" className="text-[13px] text-muted empty:hidden">
        {note}
      </p>
    </div>
  );
}

const COPIED = `Copied, and cleared in a minute. ${NOBODY_ASKS} Anyone who has them can take over your account.`;

/**
 * Keeping the words in a password manager: saved there like any password,
 * with your username and selfchat's website, so it's found again and
 * filled in on the sign-in screen. A real sign-in form, so a password
 * manager that offers to save one can.
 */
export function PasswordManagerForm({ words, onSaved, onBack }: { words: string[]; onSaved: () => void; onBack: ReactNode }) {
  const profile = useAppState().data?.profile;
  const settings = useAppState().data?.settings;
  const update = useUpdateSettings();
  const [copied, setCopied] = useState<"site" | "name" | "words" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const copy = async (what: "site" | "name" | "words", text: string) => {
    setError(null);
    try {
      if (what === "words") await api.copyRecoveryWords();
      else await navigator.clipboard.writeText(text);
      setCopied(what);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const field = (what: "site" | "name" | "words", title: string, input: ReactNode, text: string) => (
    <Row
      title={title}
      detail={input}
    >
      <Button size="sm" aria-label={`Copy the ${title.toLowerCase()}`} onClick={() => void copy(what, text)}>
        {copied === what ? <Check /> : <Copy />} {copied === what ? "Copied" : "Copy"}
      </Button>
    </Row>
  );
  const plain = "w-full truncate bg-transparent text-[13px] text-muted outline-none";
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (settings) update.mutate({ ...settings, wordsInPasswordManager: true, askFriendsLater: false });
        onSaved();
      }}
    >
      <p className="text-[13.5px] leading-relaxed text-muted">
        Add a login in your password manager with these three. It fills the words in for you when you sign in again.
      </p>
      <div className={settingsList}>
        {field("site", "Website", <input readOnly name="url" aria-label="Website" className={plain} value={DOCS_SITE} />, DOCS_SITE)}
        {field(
          "name",
          "Username",
          <input readOnly name="username" autoComplete="username" aria-label="Username" className={plain} value={profile?.name ?? ""} />,
          profile?.name ?? "",
        )}
        {field(
          "words",
          "Password",
          <input readOnly type="password" name="password" autoComplete="new-password" aria-label="Your 24 recovery words" className={plain} value={words.join(" ")} />,
          "",
        )}
      </div>
      <p aria-live="polite" className={cn("text-[13px]", error ? "text-danger" : "text-muted")}>
        {error ?? (copied === "words" ? COPIED : "The password is your 24 recovery words. Anyone who gets into that password manager has them.")}
      </p>
      <div className="flex items-center justify-between gap-2">
        {onBack}
        <Button variant="primary" type="submit">
          I've saved it
        </Button>
      </div>
    </form>
  );
}

export function PasswordManagerDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const words = useRecoveryWords(open);
  return (
    <Dialog open={open} onClose={onClose} title="Save to your password manager" description="Keep your recovery words with your other passwords.">
      {words.data && (
        <div className="text-left">
          <PasswordManagerForm
            words={words.data}
            onSaved={onClose}
            onBack={
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
            }
          />
        </div>
      )}
    </Dialog>
  );
}

/** Asks for three of the words to make sure they were saved. */
export function ConfirmWords({
  words,
  onConfirmed,
  onBack,
}: {
  words: string[];
  onConfirmed: () => void;
  onBack: () => void;
}) {
  const picks = useMemo(() => {
    const idx = new Set<number>();
    while (idx.size < 3) idx.add(Math.floor(Math.random() * words.length));
    return [...idx].sort((a, b) => a - b);
  }, [words]);
  const [answers, setAnswers] = useState<string[]>(["", "", ""]);
  const [wrong, setWrong] = useState(false);

  const check = () => {
    const ok = picks.every((p, i) => answers[i]!.trim().toLowerCase() === words[p]);
    setWrong(!ok);
    if (ok) onConfirmed();
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        check();
      }}
    >
      <div className="grid grid-cols-3 gap-3">
        {picks.map((p, i) => (
          <label key={p} className="flex flex-col gap-1.5">
            <span className="text-[13px] text-muted">Word {p + 1}</span>
            <Input
              autoFocus={i === 0}
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              value={answers[i]}
              onChange={(e) => setAnswers((a) => a.map((v, j) => (j === i ? e.target.value : v)))}
            />
          </label>
        ))}
      </div>
      {wrong && <p className="text-[13px] text-danger">One of those doesn't match. Check your saved words and try again.</p>}
      <div className="flex justify-between">
        <Button variant="ghost" onClick={onBack}>
          Show the words again
        </Button>
        <Button variant="primary" type="submit" disabled={answers.some((a) => !a.trim())}>
          Confirm
        </Button>
      </div>
    </form>
  );
}

/**
 * What the recovery words mean, said plainly before they're shown: they
 * are the account, and nobody can get it back without them.
 */
export function WordsWarning() {
  return (
    <div className="rounded-2xl border border-warning/40 bg-warning/10 p-4">
      <p className="flex items-center gap-2 font-medium text-fg">
        <ShieldAlert className="size-4 shrink-0 text-warning" /> These 24 words are your account
      </p>
      <ul className="mt-2.5 flex flex-col gap-2 text-[13px] leading-relaxed text-muted">
        <li className="flex gap-2.5">
          <Lock className="mt-0.5 size-3.5 shrink-0 text-faint" />
          <span>
            <span className="text-fg">Anyone who has them can open your account</span> and read your new messages. Never
            share them, not even with someone saying they're from selfchat.
          </span>
        </li>
        <li className="flex gap-2.5">
          <ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-faint" />
          <span>
            <span className="text-fg">If you lose them and every device, your account is gone.</span> There's no
            password reset and no company that can get it back.
          </span>
        </li>
        <li className="flex gap-2.5">
          <Ban className="mt-0.5 size-3.5 shrink-0 text-faint" />
          <span>
            Write them on paper, or print them, and keep it somewhere very safe, like with your passport. Don't screenshot
            them, email them or keep them in a chat or notes app.
          </span>
        </li>
      </ul>
    </div>
  );
}

/**
 * Replacing your recovery words, if someone else may have seen them: new
 * words and a new identity key. Friends and chats stay; the old words stop
 * working once friends' apps and your mailboxes hear about it. First you
 * pick which of your other devices you still trust: the rest are removed,
 * and only the ones you keep get the new words.
 */
export function ReplaceWordsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [step, setStep] = useState<"intro" | "devices" | "words" | "confirm">("intro");
  const [words, setWords] = useState<string[] | null>(null);
  const others = (useDevices().data ?? []).filter((d) => !d.thisDevice);
  const [keep, setKeep] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();

  useEffect(() => {
    if (open && !words) {
      setStep("intro");
      setKeep([]);
      setError(null);
    }
  }, [open, words]);

  const replace = async () => {
    setBusy(true);
    setError(null);
    try {
      setWords(await api.replaceRecoveryWords(keep));
      setStep("words");
      await qc.invalidateQueries();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    await api.confirmRecoverySaved();
    await qc.invalidateQueries();
    setWords(null);
    onClose();
  };

  return (
    <Dialog
      open={open}
      // Once the words are replaced, closing waits until they're saved.
      onClose={() => !busy && !words && onClose()}
      title={words ? "Save your new recovery words" : "Replace your recovery words"}
      description={
        words ? "Your old words don't open your account any more. These do." : "If someone else may have seen your words, make new ones."
      }
      className="max-w-xl"
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={step} {...slide} className="text-left">
          {step === "intro" && (
            <>
              <ul className="flex list-disc flex-col gap-1.5 pl-5 text-[13.5px] text-muted">
                <li>You get 24 new words. Your friends and chats stay.</li>
                <li>You choose which of your other devices you still trust. The others are removed and don't get the new words.</li>
                <li>Your friends' apps switch to your new key and show that it changed, with a new safety code.</li>
                <li>Your old words stop working: friends' apps and your mailboxes refuse them from then on.</li>
                <li>Friends who keep a piece of your words get new pieces.</li>
              </ul>
              <DocsLink path="privacy-and-safety/recovery-words#if-someone-saw-your-words" className="mt-3">
                What replacing your words does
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
                {others.length > 0 ? (
                  <Button variant="primary" onClick={() => setStep("devices")}>
                    Next
                  </Button>
                ) : (
                  <Button variant="danger" onClick={() => void replace()} disabled={busy}>
                    {busy ? "Replacing…" : "Make new words"}
                  </Button>
                )}
              </div>
            </>
          )}
          {step === "devices" && (
            <>
              <p className="text-[13.5px] text-muted">
                Tick the devices you still trust. Any device you don&apos;t tick is removed from your account and your chats, and
                never gets the new words. If one may be lost or stolen, leave it unticked.
              </p>
              <ul className={cn(settingsList, "mt-3")}>
                {others.map((d) => {
                  const on = keep.includes(d.id);
                  return (
                    <li key={d.id} className="border-b border-line last:border-b-0">
                      <Row as="label" title={d.name}
                        detail={d.online ? "Online now" : d.lastSeen ? `Last seen ${new Date(d.lastSeen).toLocaleDateString()}` : "Not seen yet"}>
                        <Checkbox
                          checked={on}
                          onCheckedChange={(v) => setKeep((k) => (v === true ? [...k, d.id] : k.filter((x) => x !== d.id)))}
                        />
                      </Row>
                    </li>
                  );
                })}
              </ul>
              <p className="mt-3 text-[12.5px] text-faint" aria-live="polite">
                {others.length - keep.length === 0
                  ? "All your devices stay."
                  : `${others.length - keep.length} of your devices will be removed.`}
              </p>
              {error && (
                <p role="alert" className="mt-3 text-[13px] text-danger">
                  {error}
                </p>
              )}
              <div className="mt-5 flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setStep("intro")} disabled={busy}>
                  Back
                </Button>
                <Button variant="danger" onClick={() => void replace()} disabled={busy}>
                  {busy ? "Replacing…" : "Make new words"}
                </Button>
              </div>
            </>
          )}
          {step === "words" && words && (
            <div className="flex flex-col gap-4">
              <WordsGrid words={words} />
              <SaveWordsActions words={words} />
              <div className="flex justify-end">
                <Button variant="primary" onClick={() => setStep("confirm")}>
                  I've saved them
                </Button>
              </div>
            </div>
          )}
          {step === "confirm" && words && (
            <ConfirmWords words={words} onBack={() => setStep("words")} onConfirmed={() => void finish()} />
          )}
        </motion.div>
      </AnimatePresence>
    </Dialog>
  );
}
