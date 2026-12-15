import { useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, ChevronRight, KeyRound, Laptop, Lock, MessageCircle, ServerOff, ShieldCheck, Smartphone, UserPlus } from "@selfchat/ui/icons";
import { Avatar, Button, Field, Input, Wordmark, cn, slide } from "@selfchat/ui";
import { api, errorMessage, randomAvatarColor } from "../core/api";
import { qk, stateQuery, useSelfchatMailboxAvailable } from "../core/queries";
import { useUi } from "../core/ui-store";
import { ConfirmWords, SaveWordsActions, WordsGrid, WordsWarning } from "../components/recovery";
import { useGifStatus } from "../components/gif-button";
import { GifStep, MailboxStep, askBeforeGifs } from "../components/welcome-setup";
import { DocsLink } from "../components/docs-link";
import { WindowFrame } from "../components/window-frame";
import { isIpad, isMobileDevice } from "../lib/platform";

export const Route = createFileRoute("/welcome")({
  beforeLoad: async ({ context }) => {
    const state = await context.queryClient.ensureQueryData(stateQuery);
    if (state.profile) throw redirect({ to: "/direct" });
  },
  component: Welcome,
});

type Step = "hello" | "profile" | "protect" | "words" | "confirm" | "mailbox" | "gifs";

/**
 * The first screens: create an account, add this device to one you have,
 * or restore with your recovery words. A new account is asked how to
 * protect itself (another device, or the recovery words), not shown 24
 * words straight away, then who holds their messages while they're offline
 * and who searches GIFs.
 */
function Welcome() {
  const [step, setStep] = useState<Step>("hello");
  const [name, setName] = useState("");
  // A random colour for the initials until a picture is added.
  const [color] = useState<string>(randomAvatarColor);
  const [words, setWords] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const openDialog = useUi((s) => s.open);

  // selfchat's own servers, offered only when this version knows them.
  const offersMailbox = useSelfchatMailboxAvailable().data ?? false;
  const offersGifs = useGifStatus().data?.selfchatRelay ?? false;

  const finish = async () => {
    await qc.invalidateQueries({ queryKey: qk.state });
    await navigate({ to: "/direct" });
    openDialog("addFriend");
  };

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const acct = await api.createAccount(name, color);
      setWords(acct.words);
      await askBeforeGifs().catch(() => {}); // Its own step asks; it's in Settings too.
      void qc.invalidateQueries({ queryKey: qk.state });
      setStep("protect");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const wide = step === "words" || step === "confirm";
  return (
    <WindowFrame>
      <div className="flex flex-1 overflow-y-auto">
        {/* Who we are, beside every step; hidden in a narrow window. */}
        <aside className="relative hidden w-[42%] max-w-[520px] shrink-0 flex-col justify-between overflow-hidden border-r border-line bg-pane p-10 lg:flex">
          <div
            aria-hidden
            className="pointer-events-none absolute -top-32 -left-24 size-[420px] rounded-full opacity-25 blur-3xl"
            style={{ background: "radial-gradient(circle, var(--color-volt), transparent 70%)" }}
          />
          <Wordmark className="relative h-8" />
          <div className="relative">
            <h1 className="font-display text-[38px] leading-[1.05] font-semibold tracking-tight">Chat you run yourself.</h1>
            <ul className="mt-6 flex flex-col gap-3.5 text-[14px] text-muted">
              <Point icon={<UserPlus />}>No phone number or email. Your username is all friends see.</Point>
              <Point icon={<ShieldCheck />}>End-to-end encrypted. Only you and the people you talk to can read it.</Point>
              <Point icon={<ServerOff />}>Messages go straight between devices. You choose who holds them while you're offline.</Point>
            </ul>
          </div>
          <p className="relative flex items-center gap-1.5 text-[12.5px] text-faint">
            <Lock className="size-3.5" /> Your keys are made on this device and never leave it.
          </p>
        </aside>

        <main className="flex flex-1 items-start justify-center overflow-y-auto px-5 pt-6 pb-8 sm:items-center sm:p-8">
          <div className={cn("w-full", wide ? "max-w-2xl" : "max-w-md")}>
            <AnimatePresence mode="wait" initial={false}>
              <motion.div key={step} {...slide}>
                {step === "hello" && (
                  <div className="flex flex-col gap-6">
                    <div className="lg:hidden">
                      <Wordmark className="h-8" />
                    </div>
                    <div>
                      <h2 className="font-display text-3xl font-semibold tracking-tight">Welcome to selfchat</h2>
                      <p className="mt-2 text-muted">New here? Create an account. Already use selfchat? Sign in below.</p>
                    </div>
                    <Choice
                      primary
                      icon={<MessageCircle />}
                      title="Create an account"
                      detail="Takes a minute: just pick a username. No email or phone number."
                      onClick={() => setStep("profile")}
                    />
                    <div className="flex flex-col gap-2.5">
                      <h3 className="flex items-center gap-3 text-[12px] font-medium tracking-wide text-muted uppercase">
                        Sign in <span aria-hidden className="h-px flex-1 bg-line" />
                      </h3>
                      <Choice
                        icon={<Smartphone />}
                        title="Sign in with your phone or computer"
                        detail={
                          isMobileDevice
                            ? "Have selfchat on another device? Scan the QR code it shows and your chats come over."
                            : "Have selfchat on another device? Share a code between them and your chats come over."
                        }
                        onClick={() => navigate({ to: "/link" })}
                      />
                      <Choice
                        icon={<KeyRound />}
                        title="Sign in with your recovery words"
                        detail="Lost every device? Type the 24 words you saved."
                        onClick={() => navigate({ to: "/restore" })}
                      />
                    </div>
                  </div>
                )}

                {step === "profile" && (
                  <form
                    className="flex flex-col gap-6"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void create();
                    }}
                  >
                    <BackButton onClick={() => setStep("hello")} />
                    <div>
                      <h2 className="font-display text-3xl font-semibold tracking-tight">What should friends call you?</h2>
                      <p className="mt-2 text-muted">You can change this, and add a picture, any time.</p>
                    </div>
                    <Avatar name={name || "?"} color={color} size="xl" />
                    <Field label="Username" error={error}>
                      <Input autoFocus maxLength={64} placeholder="e.g. Alice" value={name} onChange={(e) => setName(e.target.value)} />
                    </Field>
                    <Button variant="primary" size="lg" type="submit" disabled={!name.trim() || busy}>
                      {busy ? "Creating your account…" : "Continue"}
                    </Button>
                  </form>
                )}

                {step === "protect" && (
                  <div className="flex flex-col gap-6">
                    <div>
                      <h2 className="font-display text-3xl font-semibold tracking-tight">Protect your account</h2>
                      <p className="mt-2 text-muted">
                        There's no password to reset, so pick how you'd get back in if you lost this {deviceWord()}. One is
                        enough; both is best.
                      </p>
                      <DocsLink path="privacy-and-safety/recovery-words" className="mt-2" />
                    </div>
                    <div className="flex flex-col gap-2.5">
                      <Choice
                        icon={<Laptop />}
                        title="Add selfchat on another device"
                        detail="Your phone or another computer. Either one can bring the other back. Do it from Settings › Your devices whenever you like."
                      />
                      <Choice
                        primary
                        icon={<KeyRound />}
                        title="Save your recovery words"
                        detail="24 words that are your account: they bring everything back if you lose every device. Kept somewhere very safe, they're the surest way back."
                        onClick={() => setStep("words")}
                      />
                    </div>
                    <div className="flex items-center justify-between border-t border-line pt-5">
                      <Button variant="ghost" onClick={() => setStep("mailbox")}>
                        Do this later
                      </Button>
                      <Button variant="primary" size="lg" onClick={() => setStep("words")}>
                        Save recovery words <ArrowRight />
                      </Button>
                    </div>
                  </div>
                )}

                {step === "words" && (
                  <div className="flex flex-col gap-6">
                    <BackButton onClick={() => setStep("protect")} />
                    <div>
                      <h2 className="font-display text-3xl font-semibold tracking-tight">Your recovery words</h2>
                      <p className="mt-2 max-w-xl text-muted">Read this first, then write the words down in order.</p>
                    </div>
                    <WordsWarning />
                    <WordsGrid words={words} />
                    <SaveWordsActions words={words} />
                    <div className="flex items-center justify-between border-t border-line pt-5">
                      <Button variant="ghost" onClick={() => setStep("mailbox")}>
                        Do this later
                      </Button>
                      <Button variant="primary" size="lg" onClick={() => setStep("confirm")}>
                        I've saved them <ArrowRight />
                      </Button>
                    </div>
                  </div>
                )}

                {step === "confirm" && (
                  <div className="flex flex-col gap-6">
                    <div>
                      <h2 className="font-display text-3xl font-semibold tracking-tight">Check your words</h2>
                      <p className="mt-2 text-muted">Type these three words from your saved list.</p>
                    </div>
                    <ConfirmWords
                      words={words}
                      onBack={() => setStep("words")}
                      onConfirmed={async () => {
                        await api.confirmRecoverySaved();
                        setStep("mailbox");
                      }}
                    />
                  </div>
                )}

                {step === "mailbox" && (
                  <MailboxStep offered={offersMailbox} onNext={() => (offersGifs ? setStep("gifs") : void finish())} />
                )}

                {step === "gifs" && <GifStep onNext={() => void finish()} />}
              </motion.div>
            </AnimatePresence>
          </div>
        </main>
      </div>
    </WindowFrame>
  );
}

/** "computer" on a desktop, "iPad" on an iPad, "phone" on a phone. */
function deviceWord() {
  if (isIpad) return "iPad";
  return /Android|iPhone/.test(navigator.userAgent) ? "phone" : "computer";
}

function Point({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-start gap-3">
      <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface text-volt-text [&_svg]:size-4">{icon}</span>
      <span className="leading-relaxed">{children}</span>
    </li>
  );
}

/** A big choice: an icon, a title and a line. Without `onClick`, it's information. */
function Choice({
  icon,
  title,
  detail,
  onClick,
  primary,
}: {
  icon: ReactNode;
  title: string;
  detail: string;
  onClick?: () => void;
  primary?: boolean;
}) {
  const body = (
    <>
      <span
        className={cn(
          "flex size-11 shrink-0 items-center justify-center rounded-[14px] [&_svg]:size-5",
          primary ? "bg-volt text-on-volt" : "bg-surface-2 text-volt-text",
        )}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-fg">{title}</span>
        <span className="mt-0.5 block text-[13px] leading-relaxed text-muted">{detail}</span>
      </span>
      {onClick && <ChevronRight className="size-4 shrink-0 text-faint transition-transform group-hover:translate-x-0.5" />}
    </>
  );
  const box = cn(
    "flex w-full items-center gap-4 rounded-2xl border px-4 py-3.5 text-left",
    primary ? "border-volt/50 bg-volt-soft" : "border-line bg-surface",
  );
  return onClick ? (
    <motion.button type="button" whileTap={{ scale: 0.985 }} onClick={onClick} className={cn("group transition-colors hover:border-line-strong", box)}>
      {body}
    </motion.button>
  ) : (
    <div className={box}>{body}</div>
  );
}

function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="inline-flex w-fit items-center gap-1 text-[13px] text-muted hover:text-fg">
      <ArrowLeft className="size-4" /> Back
    </button>
  );
}
