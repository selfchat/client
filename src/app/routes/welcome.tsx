import { useState } from "react";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Lock } from "lucide-react";
import { Avatar, Button, Field, Input, Wordmark, cn } from "@selfchat/ui";
import { AVATAR_COLORS, api, errorMessage, randomAvatarColor } from "../core/api";
import { qk, stateQuery } from "../core/queries";
import { useUi } from "../core/ui-store";
import { ConfirmWords, SaveWordsActions, WordsGrid } from "../components/recovery";
import { WindowFrame } from "../components/window-frame";

export const Route = createFileRoute("/welcome")({
  beforeLoad: async ({ context }) => {
    const state = await context.queryClient.ensureQueryData(stateQuery);
    if (state.profile) throw redirect({ to: "/direct" });
  },
  component: Welcome,
});

type Step = "hello" | "profile" | "words" | "confirm";

function Welcome() {
  const [step, setStep] = useState<Step>("hello");
  const [name, setName] = useState("");
  const [color, setColor] = useState<string>(randomAvatarColor);
  const [words, setWords] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const openDialog = useUi((s) => s.open);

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
      setStep("words");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <WindowFrame>
      <div className="flex flex-1 items-center justify-center overflow-y-auto p-8">
        <div className={cn("w-full", step === "words" || step === "confirm" ? "max-w-2xl" : "max-w-md")}>
          {step === "hello" && (
            <div className="flex flex-col items-start gap-6">
              <Wordmark className="[&_svg]:size-9 [&>span]:text-2xl" />
              <div>
                <h1 className="font-display text-[40px] leading-[1.05] font-semibold tracking-tight">
                  Chat you run yourself.
                </h1>
                <p className="mt-3 text-[15px] leading-relaxed text-muted">
                  No account, email or phone number. Your messages stay on your devices, end-to-end encrypted.
                </p>
              </div>
              <div className="flex gap-2">
                <Button variant="primary" size="lg" onClick={() => setStep("profile")}>
                  Get started <ArrowRight />
                </Button>
                <Button variant="ghost" size="lg" onClick={() => navigate({ to: "/link" })}>
                  I already use selfchat
                </Button>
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
                <h1 className="font-display text-3xl font-semibold tracking-tight">What should friends call you?</h1>
                <p className="mt-2 text-muted">You can change this any time.</p>
              </div>
              <div className="flex items-center gap-4">
                <Avatar name={name || "?"} color={color} size="xl" />
                <div className="flex flex-wrap gap-2">
                  {AVATAR_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      aria-label={`Colour ${c}`}
                      aria-pressed={c === color}
                      onClick={() => setColor(c)}
                      className={cn(
                        "size-7 rounded-[9px] ring-offset-2 ring-offset-ground transition",
                        c === color && "ring-2 ring-fg",
                      )}
                      style={{ background: c }}
                    />
                  ))}
                </div>
              </div>
              <Field label="Your name" error={error}>
                <Input
                  autoFocus
                  maxLength={64}
                  placeholder="e.g. Alice"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
              <Button variant="primary" size="lg" type="submit" disabled={!name.trim() || busy}>
                {busy ? "Creating your account…" : "Continue"}
              </Button>
            </form>
          )}

          {step === "words" && (
            <div className="flex flex-col gap-6">
              <div>
                <h1 className="font-display text-3xl font-semibold tracking-tight">
                  Save your recovery words so you never lose your chats
                </h1>
                <p className="mt-2 max-w-xl text-muted">
                  These 24 words are your account. If you lose this device, they bring everything back. Keep them
                  private: anyone who has them can open your account.
                </p>
              </div>
              <WordsGrid words={words} />
              <SaveWordsActions words={words} />
              <div className="flex items-center justify-between border-t border-line pt-5">
                <Button variant="ghost" onClick={finish}>
                  Remind me later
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
                <h1 className="font-display text-3xl font-semibold tracking-tight">Check your words</h1>
                <p className="mt-2 text-muted">Type these three words from your saved list.</p>
              </div>
              <ConfirmWords
                words={words}
                onBack={() => setStep("words")}
                onConfirmed={async () => {
                  await api.confirmRecoverySaved();
                  await finish();
                }}
              />
            </div>
          )}

          {step !== "hello" && (
            <p className="mt-10 flex items-center gap-1.5 text-[12.5px] text-faint">
              <Lock className="size-3.5" /> Your keys are made on this device and never leave it.
            </p>
          )}
        </div>
      </div>
    </WindowFrame>
  );
}

function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex w-fit items-center gap-1 text-[13px] text-muted hover:text-fg"
    >
      <ArrowLeft className="size-4" /> Back
    </button>
  );
}
