import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { useQueryClient } from "@tanstack/react-query";
import { Ban, Download, Lock, Printer, ShieldAlert } from "@selfchat/ui/icons";
import { Button, Checkbox, Dialog, Input, cn, slide } from "@selfchat/ui";
import { api, errorMessage } from "../core/api";
import { useDevices } from "../core/queries";
import { DocsLink } from "./docs-link";

export function WordsGrid({ words, className }: { words: string[]; className?: string }) {
  return (
    <ol data-selectable className={cn("grid grid-cols-4 gap-1.5", className)}>
      {words.map((w, i) => (
        <li key={i} className="flex items-baseline gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5">
          <span className="w-4 text-right font-mono text-[11px] text-faint">{i + 1}</span>
          <span className="font-mono text-[13.5px] text-fg">{w}</span>
        </li>
      ))}
    </ol>
  );
}

/** The print-out. Hidden on screen; only this prints. */
function PrintSheet({ words }: { words: string[] }) {
  return createPortal(
    <div className="print-only" style={{ fontFamily: "Geist Variable, sans-serif", padding: 40 }}>
      <h1 style={{ fontSize: 24, marginBottom: 8 }}>selfchat recovery words</h1>
      <p style={{ marginBottom: 24, maxWidth: 520 }}>
        Keep this somewhere safe and private. These words are the only way back into your account, and anyone who
        has them can open it.
      </p>
      <ol style={{ columns: 3, fontFamily: "Geist Mono Variable, monospace", fontSize: 16, lineHeight: 2 }}>
        {words.map((w, i) => (
          <li key={i}>
            {i + 1}. {w}
          </li>
        ))}
      </ol>
    </div>,
    document.body,
  );
}

/** "Save as a file", "Print" and a status line. */
export function SaveWordsActions({ words, onSaved }: { words: string[]; onSaved?: () => void }) {
  const [note, setNote] = useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <PrintSheet words={words} />
      <Button
        onClick={async () => {
          try {
            if (await api.saveRecoveryWordsAs()) {
              setNote("Saved. Keep the file somewhere only you can reach.");
              onSaved?.();
            }
          } catch (e) {
            setNote(errorMessage(e));
          }
        }}
      >
        <Download /> Save as a file
      </Button>
      <Button
        onClick={() => {
          window.print();
          onSaved?.();
        }}
      >
        <Printer /> Print
      </Button>
      {note && <span className="text-[13px] text-muted">{note}</span>}
    </div>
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
              <ul className="mt-3 flex flex-col gap-1 rounded-xl border border-line bg-surface p-1.5">
                {others.map((d) => {
                  const on = keep.includes(d.id);
                  return (
                    <li key={d.id}>
                      <label className="flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 hover:bg-hover">
                        <Checkbox
                          checked={on}
                          onCheckedChange={(v) => setKeep((k) => (v === true ? [...k, d.id] : k.filter((x) => x !== d.id)))}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-fg">{d.name}</span>
                          <span className="block text-[12.5px] text-faint">
                            {d.online ? "Online now" : d.lastSeen ? `Last seen ${new Date(d.lastSeen).toLocaleDateString()}` : "Not seen yet"}
                          </span>
                        </span>
                      </label>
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
