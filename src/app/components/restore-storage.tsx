/**
 * Restoring from your backup storage on a new device: say where it is, then
 * pick one of the backups there. Each kind of storage has its own first step
 * (S3 details to type, or signing in to Google Drive or OneDrive) and the
 * same list after it.
 */
import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { Button, Select, Spinner, StatusDot, cn, collapse } from "@selfchat/ui";
import { api, errorMessage, type FoundBackup, type S3Keys, type S3Location } from "../core/api";
import {
  ADD_CHOICES,
  EMPTY_CLIENT,
  EMPTY_FORM,
  SIGN_IN_STORAGE,
  formLocation,
  formReady,
  isSignInKind,
  signInReady,
  type AddableKind,
  type S3Form,
  type SignInKind,
} from "../lib/backup-storage";
import { formatSize } from "../lib/images";
import { SignInFields, SignInWaiting, useBackupSignIn } from "./backup-sign-in";
import { S3Fields } from "./backup-storage";
import { DocsLink } from "./docs-link";

/** The backup to restore, the words it was found with and how to reach it. */
export type PickedBackup = { words: string; backup: string } & (
  | { from: "s3"; location: S3Location; keys: S3Keys }
  | { from: "signIn"; signIn: string }
);

type Props = {
  words: string;
  /** All the recovery words are typed. */
  ready: boolean;
  picked: PickedBackup | null;
  onPick: (b: PickedBackup | null) => void;
};

export function RestoreFromStorage(props: Props) {
  const [kind, setKind] = useState<AddableKind>("s3");
  const { onPick } = props;
  // Closing this part (another source picked) forgets what was chosen.
  useEffect(() => () => onPick(null), [onPick]);
  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-line bg-surface p-4">
      <div className="flex items-center justify-between gap-4">
        <span className="text-[13px] font-medium text-muted">Storage</span>
        <Select
          label="Storage"
          value={kind}
          onChange={(k) => {
            setKind(k);
            onPick(null);
          }}
          options={ADD_CHOICES.map(({ value, label }) => ({ value, label }))}
          className="min-w-[14rem]"
        />
      </div>
      {isSignInKind(kind) ? <FromSignIn key={kind} kind={kind} {...props} /> : <FromS3 {...props} />}
    </div>
  );
}

/** Enter in a field does this part's next step; it doesn't send the whole form. */
function onEnter(step: () => void) {
  return (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
      e.preventDefault();
      step();
    }
  };
}

function FromS3({ words, ready, picked, onPick }: Props) {
  const [form, setForm] = useState<S3Form>(EMPTY_FORM);
  const find = useMutation({
    mutationFn: async (asked: { words: string; location: S3Location; keys: S3Keys }) => ({
      ...asked,
      backups: await api.findStorageBackups(asked.words, asked.location, asked.keys),
    }),
    onSuccess: ({ backups, ...at }) => onPick(backups[0] ? { from: "s3", ...at, backup: backups[0].name } : null),
  });
  // What was found belongs to the words it was found with.
  const found = find.data?.words === words ? find.data : null;
  const canFind = ready && formReady(form) && !find.isPending;
  const look = () => {
    if (!canFind) return;
    onPick(null);
    find.mutate({ words, location: formLocation(form), keys: { accessKey: form.accessKey, secretKey: form.secretKey } });
  };
  return (
    <div className="flex flex-col gap-4" onKeyDown={onEnter(look)}>
      <S3Fields
        form={form}
        onChange={(f) => {
          setForm(f);
          onPick(null);
          find.reset();
        }}
      />
      <FindButton disabled={!canFind} busy={find.isPending} ready={ready} onClick={look} />
      <Failed error={find.error} />
      {found && (
        <Found
          backups={found.backups}
          none="No backups for these recovery words are there. Check the bucket, the folder and your words."
          picked={picked?.backup ?? null}
          onPick={(backup) => onPick({ from: "s3", words: found.words, location: found.location, keys: found.keys, backup })}
        />
      )}
    </div>
  );
}

function FromSignIn({ kind, words, ready, picked, onPick }: Props & { kind: SignInKind }) {
  const { name, guide } = SIGN_IN_STORAGE[kind];
  const [client, setClient] = useState(EMPTY_CLIENT);
  const signIn = useBackupSignIn();
  const find = useMutation({
    mutationFn: async (asked: { words: string; signIn: string }) => ({
      ...asked,
      backups: await api.findSignedInBackups(asked.words, asked.signIn),
    }),
    onSuccess: ({ backups, words, signIn }) =>
      onPick(backups[0] ? { from: "signIn", words, signIn, backup: backups[0].name } : null),
  });
  // The words as they are once the browser comes back.
  const latest = useRef({ words, ready });
  latest.current = { words, ready };
  const look = (done: string) => {
    if (!latest.current.ready || find.isPending) return;
    onPick(null);
    find.mutate({ words: latest.current.words, signIn: done });
  };
  const done = signIn.signedIn;
  const found = find.data?.words === words && find.data.signIn === done ? find.data : null;
  const canSignIn = signInReady(kind, client, null) && !signIn.busy;
  const start = () => {
    if (canSignIn) signIn.start({ kind, client, storage: null, then: look });
  };
  const forget = () => {
    signIn.cancel();
    onPick(null);
    find.reset();
  };
  if (done) {
    return (
      <>
        <div className="flex flex-wrap items-center gap-3">
          <p role="status" className="flex flex-1 items-center gap-2 text-[13px] text-muted">
            <StatusDot state="ok" /> Signed in to {name}.
          </p>
          <Button type="button" size="sm" variant="ghost" onClick={forget}>
            Use another account
          </Button>
        </div>
        <FindButton disabled={!ready || find.isPending} busy={find.isPending} ready={ready} onClick={() => look(done)} />
        <Failed error={find.error} />
        {found && (
          <Found
            backups={found.backups}
            none="No backups for these recovery words are there. Check your words, and that you used the same account and client ID."
            picked={picked?.backup ?? null}
            onPick={(backup) => onPick({ from: "signIn", words: found.words, signIn: done, backup })}
          />
        )}
      </>
    );
  }
  return (
    <div className="flex flex-col gap-4" onKeyDown={onEnter(start)}>
      <div className="flex flex-col gap-2">
        <p className="text-[12.5px] leading-relaxed text-muted">
          Use the same client ID as before: backups can only be seen by the app that made them.
        </p>
        <DocsLink path={guide}>Step-by-step guide</DocsLink>
      </div>
      <SignInFields
        kind={kind}
        client={client}
        saved={null}
        onChange={(c) => {
          setClient(c);
          signIn.cancel();
        }}
      />
      <Failed error={signIn.error} />
      <AnimatePresence initial={false}>
        {signIn.page && (
          <motion.div key="waiting" {...collapse} className="overflow-hidden">
            <SignInWaiting page={signIn.page} onCancel={signIn.cancel} />
          </motion.div>
        )}
      </AnimatePresence>
      <div>
        <Button type="button" disabled={!canSignIn} onClick={start}>
          {signIn.busy && !signIn.page && <Spinner />}
          Sign in
        </Button>
      </div>
    </div>
  );
}

function FindButton({ disabled, busy, ready, onClick }: { disabled: boolean; busy: boolean; ready: boolean; onClick: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" disabled={disabled} onClick={onClick}>
        {busy && <Spinner />}
        {busy ? "Looking…" : "Find backups"}
      </Button>
      {!ready && <span className="text-[12.5px] text-faint">Enter your 24 recovery words first.</span>}
    </div>
  );
}

function Failed({ error }: { error: unknown }) {
  return error ? (
    <p role="alert" className="text-[13px] leading-relaxed text-danger">
      {errorMessage(error)}
    </p>
  ) : null;
}

/** The backups found, newest first, or `none`. */
function Found({
  backups,
  none,
  picked,
  onPick,
}: {
  backups: FoundBackup[];
  none: string;
  picked: string | null;
  onPick: (name: string) => void;
}) {
  if (backups.length === 0) {
    return (
      <p role="status" className="text-[13px] leading-relaxed text-muted">
        {none}
      </p>
    );
  }
  return (
    <div role="radiogroup" aria-label="Backups, newest first" className="flex max-h-60 flex-col gap-1 overflow-y-auto">
      {backups.map((b, i) => (
        <button
          key={b.name}
          type="button"
          role="radio"
          aria-checked={picked === b.name}
          onClick={() => onPick(b.name)}
          className={cn(
            "flex items-center gap-3 rounded-xl border px-3 py-2 text-left transition-colors",
            picked === b.name ? "border-volt bg-volt-soft" : "border-line hover:bg-hover",
          )}
        >
          <span className="min-w-0 flex-1">
            <span className="block text-[13.5px] font-medium">{new Date(b.at).toLocaleString()}</span>
            {i === 0 && <span className="block text-[11.5px] text-faint">Newest</span>}
          </span>
          <span className="text-[12.5px] text-muted">{formatSize(b.size)}</span>
        </button>
      ))}
    </div>
  );
}
