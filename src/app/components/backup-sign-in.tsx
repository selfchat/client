/**
 * Signing in to Google Drive or OneDrive with your own app: the steps, the
 * client ID (and secret) fields, and waiting for the browser. Used when
 * adding storage, on a storage's row and when restoring.
 */
import { SettingsField as Field } from "./settings-ui";
import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button, Input, Spinner } from "@selfchat/ui";
import { api, type SignInClient } from "../core/api";
import { SIGN_IN_STORAGE, type SignInKind } from "../lib/backup-storage";
import { DocsLink } from "./docs-link";

type Asked = {
  kind: SignInKind;
  client: SignInClient;
  /** The storage to sign in to, or null to add or restore. */
  storage: string | null;
  /** What to do once signed in. */
  then?: (signIn: string) => unknown;
};

/**
 * One sign-in at a time: opens the page in the browser and waits for it. It's
 * given up (or what it signed in to forgotten) when cancelled and when the
 * part of the screen using it closes.
 */
export function useBackupSignIn() {
  /** The page being waited for. */
  const [page, setPage] = useState<string | null>(null);
  const attempt = useRef<{ id: string | null; cancelled: boolean } | null>(null);

  const run = useMutation({
    mutationFn: async ({ kind, client, storage, then }: Asked) => {
      const mine: NonNullable<typeof attempt.current> = { id: null, cancelled: false };
      attempt.current = mine;
      try {
        const started = await api.startBackupSignIn(kind, client, storage);
        mine.id = started.id;
        if (mine.cancelled) {
          await api.cancelBackupSignIn(started.id);
          return null;
        }
        setPage(started.url);
        // If the browser doesn't open, the page can be opened or copied here.
        void api.openSignInPage(started.url).catch(() => {});
        await api.finishBackupSignIn(started.id);
        if (mine.cancelled) return null;
        setPage(null);
        await then?.(started.id);
        return started.id;
      } catch (e) {
        // What a cancelled sign-in says is of no interest.
        if (mine.cancelled) return null;
        throw e;
      } finally {
        if (attempt.current === mine) setPage(null);
      }
    },
  });

  const drop = () => {
    const mine = attempt.current;
    attempt.current = null;
    if (!mine) return;
    mine.cancelled = true;
    if (mine.id) void api.cancelBackupSignIn(mine.id).catch(() => {});
  };
  useEffect(() => drop, []);

  const { reset } = run;
  return {
    page,
    busy: run.isPending,
    /** The finished sign-in, until it's cancelled. */
    signedIn: run.data ?? null,
    error: run.error,
    start: (asked: Asked) => run.mutate(asked),
    cancel: () => {
      drop();
      setPage(null);
      reset();
    },
  };
}

/** The short steps, and the guide. */
export function SignInSteps({ kind }: { kind: SignInKind }) {
  const s = SIGN_IN_STORAGE[kind];
  return (
    <div className="flex flex-col gap-2.5">
      <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-[12.5px] leading-relaxed text-muted marker:text-faint">
        {s.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <DocsLink path={s.guide}>Step-by-step guide</DocsLink>
    </div>
  );
}

/** The client ID of your app, and for Google its secret. */
export function SignInFields({
  kind,
  client,
  onChange,
  saved,
  autoFocus,
}: {
  kind: SignInKind;
  client: SignInClient;
  onChange: (c: SignInClient) => void;
  /** The client ID already on this device, if any. */
  saved: string | null;
  autoFocus?: boolean;
}) {
  const s = SIGN_IN_STORAGE[kind];
  const kept = "Kept in this device's key store, and nowhere else.";
  return (
    <>
      <Field label={s.idLabel} hint={s.secret ? undefined : kept}>
        <Input
          autoFocus={autoFocus}
          spellCheck={false}
          autoComplete="off"
          className="font-mono"
          placeholder={s.idPlaceholder}
          value={client.clientId}
          onChange={(e) => onChange({ ...client, clientId: e.target.value })}
        />
      </Field>
      {s.secret && (
        <Field label="Client secret" hint={saved && client.clientId.trim() === saved ? "Leave empty to use the one on this device." : kept}>
          <Input
            type="password"
            autoComplete="new-password"
            className="font-mono"
            value={client.clientSecret}
            onChange={(e) => onChange({ ...client, clientSecret: e.target.value })}
          />
        </Field>
      )}
    </>
  );
}

/** Waiting for the browser, with a way to the page if it didn't open. */
export function SignInWaiting({ page, onCancel }: { page: string; onCancel: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-3">
      <p role="status" className="flex items-center gap-2 text-[13px] leading-relaxed text-muted">
        <Spinner /> Waiting for you to sign in in your browser…
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={() => void api.openSignInPage(page).catch(() => {})}>
          Open the page again
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => void navigator.clipboard.writeText(page).then(() => setCopied(true))}
        >
          {copied ? "Copied" : "Copy link"}
        </Button>
        <Button type="button" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
