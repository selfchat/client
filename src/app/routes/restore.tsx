import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Cloud, Eye, EyeOff, FileArchive, HardDrive, KeyRound, Server, Smartphone, TriangleAlert, Users } from "@selfchat/ui/icons";
import { Button, Field, Input, Textarea, cn, collapse } from "@selfchat/ui";
import { api, errorMessage, randomAvatarColor, type MailboxRestore } from "../core/api";
import { dateTime } from "../lib/format";
import { tidyWords } from "../lib/words-shape";
import { qk, stateQuery } from "../core/queries";
import { WindowFrame } from "../components/window-frame";
import { AskFriendsDialog } from "../components/friend-recovery";
import { DocsLink } from "../components/docs-link";
import { RestoreFromStorage, type PickedBackup } from "../components/restore-storage";

export const Route = createFileRoute("/restore")({
  beforeLoad: async ({ context }) => {
    const state = await context.queryClient.ensureQueryData(stateQuery);
    if (state.profile) throw redirect({ to: "/direct" });
  },
  component: Restore,
});

type Source = "file" | "mailbox" | "storage" | "none";

function Restore() {
  const [words, setWords] = useState("");
  const [source, setSource] = useState<Source>("file");
  const [file, setFile] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [picked, setPicked] = useState<PickedBackup | null>(null);
  // A backup from your mailbox servers says when it was made: shown before going on.
  const [back, setBack] = useState<(MailboxRestore & { madeAt: number }) | null>(null);
  const navigate = useNavigate();
  const qc = useQueryClient();

  // The words come from a password manager, into a field it knows.
  const [fill, setFill] = useState(false);
  const [shown, setShown] = useState(false);

  const count = words.trim() ? words.trim().split(/\s+/).length : 0;
  // A backup found with other words than these isn't picked.
  const chosen = { file: !!file, mailbox: true, storage: picked?.words === words, none: !!name.trim() }[source];
  const ready = count === 24 && chosen;

  const restore = async () => {
    setBusy(true);
    setError(null);
    try {
      if (source === "mailbox") {
        const r = await api.restoreFromMailbox(words);
        if (r.madeAt !== null) {
          setBack({ ...r, madeAt: r.madeAt });
          return;
        }
      } else if (source === "storage" && picked) {
        if (picked.from === "s3") await api.restoreFromStorage(words, picked.location, picked.keys, picked.backup);
        else await api.restoreFromSignedIn(words, picked.signIn, picked.backup);
      } else await api.restoreAccount(words, name, randomAvatarColor(), source === "file" ? file : null);
      await qc.invalidateQueries({ queryKey: qk.state });
      await navigate({ to: "/direct" });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const goOn = async () => {
    await qc.invalidateQueries({ queryKey: qk.state });
    await navigate({ to: "/direct" });
  };

  if (back) {
    return (
      <WindowFrame>
        <div className="flex flex-1 justify-center overflow-y-auto p-8">
          <div className="flex w-full max-w-xl flex-col gap-6 sm:my-auto">
            <div>
              <h1 className="font-display text-3xl font-semibold tracking-tight">Your chats are back</h1>
              <p className="mt-2 text-muted">
                From the backup made {dateTime(back.madeAt)}. Anything after that isn't in it.
              </p>
            </div>
            {back.olderElsewhere && (
              <div className="flex gap-3 rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-[13px]">
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
                <p className="text-fg">
                  One of your mailbox servers had an older backup than another, so the newest one was used. If that's
                  unexpected, check that server is working.
                </p>
              </div>
            )}
            <Button variant="primary" size="lg" autoFocus onClick={() => void goOn()}>
              Continue
            </Button>
          </div>
        </div>
      </WindowFrame>
    );
  }

  return (
    <WindowFrame>
      <div className="flex flex-1 justify-center overflow-y-auto p-8">
        <form
          className="flex w-full max-w-xl flex-col gap-6 sm:my-auto"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) void restore();
          }}
        >
          <button
            type="button"
            onClick={() => navigate({ to: "/welcome" })}
            className="inline-flex w-fit items-center gap-1 text-[13px] text-muted hover:text-fg"
          >
            <ArrowLeft className="size-4" /> Back
          </button>
          <div>
            <h1 className="font-display text-3xl font-semibold tracking-tight">Welcome back</h1>
            <p className="mt-2 text-muted">Enter your 24 recovery words, then pick where your chats come back from.</p>
            <DocsLink path="privacy-and-safety/recovery-words#get-your-account-back" className="mt-2" />
          </div>

          {fill ? (
            // One line and a password's name, which is what password managers fill in.
            <div className="grid gap-4 sm:grid-cols-[1fr_1.6fr]">
              <Field label="Username">
                <Input name="username" autoComplete="username" maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />
              </Field>
              <Field label="Recovery words" hint={`${count} of 24 words`}>
                <Input
                  autoFocus
                  type={shown ? "text" : "password"}
                  name="password"
                  autoComplete="current-password"
                  spellCheck={false}
                  value={words}
                  onChange={(e) => setWords(tidyWords(e.target.value))}
                />
              </Field>
            </div>
          ) : (
            <Field label="Recovery words" hint={`${count} of 24 words`}>
              <Textarea
                autoFocus
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="none"
                className="min-h-28 font-mono"
                placeholder="Type or paste your words, however they're spaced"
                value={words}
                onChange={(e) => setWords(tidyWords(e.target.value))}
              />
            </Field>
          )}
          <div className="-mt-3 flex flex-wrap gap-x-5 gap-y-2">
            {fill && (
              <TextButton onClick={() => setShown((s) => !s)}>
                {shown ? <EyeOff /> : <Eye />} {shown ? "Hide the words" : "Show the words"}
              </TextButton>
            )}
            <TextButton onClick={() => setFill((f) => !f)}>
              <KeyRound /> {fill ? "Type the words instead" : "Use your password manager"}
            </TextButton>
            <TextButton onClick={() => setAsking(true)}>
              <Users /> Ask friends for help
            </TextButton>
          </div>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-[13px] font-medium text-muted">Restore from</legend>
            <SourceOption
              icon={<FileArchive />}
              title="A backup file"
              detail={file ?? "A .selfchat file you saved earlier"}
              selected={source === "file"}
              onSelect={async () => {
                setSource("file");
                const picked = await api.pickBackupFile();
                if (picked) setFile(picked);
              }}
            />
            <SourceOption
              icon={<Smartphone />}
              title="Another device"
              detail="Use a code to copy everything from a device you already use."
              selected={false}
              onSelect={() => navigate({ to: "/link" })}
            />
            <SourceOption
              icon={<HardDrive />}
              title="My mailbox"
              detail="The daily backup on your mailbox. All you need is your recovery words."
              selected={source === "mailbox"}
              onSelect={() => setSource("mailbox")}
            />
            <SourceOption
              icon={<Cloud />}
              title="My backup storage"
              detail="Google Drive, OneDrive or an S3-compatible bucket you added."
              selected={source === "storage"}
              onSelect={() => setSource("storage")}
            />
            <SourceOption icon={<Server />} title="My community server" detail="Coming with communities" disabled />
            <SourceOption
              title="Just my account"
              detail="Start with no history. Friends can still find you."
              selected={source === "none"}
              onSelect={() => setSource("none")}
            />
          </fieldset>

          <AnimatePresence initial={false}>
            {source === "storage" && (
              <motion.div key="storage" {...collapse} className="overflow-hidden">
                <RestoreFromStorage words={words} ready={count === 24} picked={picked} onPick={setPicked} />
              </motion.div>
            )}
          </AnimatePresence>

          {source === "none" && !fill && (
            <Field label="Username">
              <Input maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
          )}

          {error && <p className="text-[13px] text-danger">{error}</p>}
          <AskFriendsDialog
            open={asking}
            onClose={() => setAsking(false)}
            onWords={(w) => {
              setWords(w.join(" "));
              setFill(false);
              setAsking(false);
            }}
          />
          <Button variant="primary" size="lg" type="submit" disabled={!ready || busy}>
            {busy ? "Restoring…" : "Restore my account"}
          </Button>
        </form>
      </div>
    </WindowFrame>
  );
}

function TextButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex w-fit items-center gap-1.5 text-[13px] text-volt-text hover:underline [&_svg]:size-3.5"
    >
      {children}
    </button>
  );
}

function SourceOption({
  icon,
  title,
  detail,
  selected,
  disabled,
  onSelect,
}: {
  icon?: React.ReactNode;
  title: string;
  detail: string;
  selected?: boolean;
  disabled?: boolean;
  onSelect?: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        "flex items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors",
        selected ? "border-volt bg-volt-soft" : "border-line hover:bg-hover",
        disabled && "opacity-45",
      )}
    >
      <span className="flex size-5 items-center justify-center text-muted [&_svg]:size-4.5">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{title}</span>
        <span className="block truncate text-[12.5px] text-faint">{detail}</span>
      </span>
    </button>
  );
}
