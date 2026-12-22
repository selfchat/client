/**
 * Settings › Backups › Backup storage: your mailboxes and the storage you
 * add (S3-compatible, Google Drive and OneDrive), each with when to back up,
 * how it's going and Back up now. The fields for S3-compatible storage, like
 * the sign-in ones, are shared with the restore screen.
 */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { ArrowLeft, Cloud, Database, HardDrive, Inbox, LogOut, Plus, Trash2 } from "@selfchat/ui/icons";
import { TOUCH, Button, Dialog, Input, Select, Spinner, StatusDot, collapse, slide } from "@selfchat/ui";
import { api, errorMessage, type BackupSchedule, type BackupStorage, type S3Keys } from "../core/api";
import { useMailboxes } from "../core/queries";
import { formatSize } from "../lib/images";
import { mailboxName } from "../lib/mailboxes";
import {
  ADD_CHOICES,
  EMPTY_CLIENT,
  EMPTY_FORM,
  PROVIDERS,
  SIGN_IN_STORAGE,
  SYNC_OPTIONS,
  WEEKDAYS,
  WHEN_OPTIONS,
  formLocation,
  formReady,
  isSignInKind,
  keepOptions,
  noBackupText,
  provider,
  scheduleDetail,
  scheduleFor,
  setUpLabel,
  setUpNote,
  signInReady,
  storageTitle,
  timeMinute,
  timeText,
  whenOf,
  type AddableKind,
  type S3Form,
  type SignInKind,
} from "../lib/backup-storage";
import { SignInFields, SignInSteps, SignInWaiting, useBackupSignIn } from "./backup-sign-in";
import { DocsLink } from "./docs-link";
import { LinkRow, Row, SelectRow, SettingsEmpty, SettingsField as Field, SettingsNote, settingsHeading, settingsList } from "./settings-ui";

export const storagesKey = ["backup-storages"] as const;

/** When new storage is backed up to, and how many backups it keeps. */
const DAILY: BackupSchedule = { every: "day", minute: 180 };
const KEEP = 7;

/** Your backup storage. Also checked every few seconds, for progress. */
export function useBackupStorages() {
  return useQuery({ queryKey: storagesKey, queryFn: () => api.backupStorages(), refetchInterval: 5_000 });
}

/** A mailbox's or an added storage's name. */
function useStorageName() {
  const mailboxes = useMailboxes().data ?? [];
  return (s: BackupStorage) => {
    if (s.s3) return storageTitle(s.s3);
    if (isSignInKind(s.kind)) return SIGN_IN_STORAGE[s.kind].name;
    const mailbox = mailboxes.find((m) => m.id === s.id);
    return mailbox ? mailboxName(mailbox) : "Mailbox";
  };
}

/** The fields for S3-compatible storage, for adding it and for restoring from it. */
export function S3Fields({ form, onChange }: { form: S3Form; onChange: (f: S3Form) => void }) {
  const p = provider(form.provider);
  const set = (patch: Partial<S3Form>) => onChange({ ...form, ...patch });
  const endpoint = formLocation(form).endpoint;
  return (
    <div className="flex flex-col gap-3">
      <SelectRow
        title="Provider"
        value={form.provider}
        // The region or account ID of one provider means nothing to another.
        onChange={(v) => set({ provider: v, place: "", region: "" })}
        options={PROVIDERS.map(({ value, label }) => ({ value, label }))}
      />
      <Field
        label={p.asks === "region" ? "Region" : p.asks === "account" ? "Account ID" : "Endpoint"}
        hint={p.asks === "endpoint" ? "The address of the server's S3 API." : endpoint ? `Endpoint: ${endpoint}` : undefined}
      >
        <Input spellCheck={false} autoComplete="off" placeholder={p.placeholder} value={form.place} onChange={(e) => set({ place: e.target.value })} />
      </Field>
      {p.asks === "endpoint" && (
        <Field label="Region (optional)">
          <Input spellCheck={false} autoComplete="off" placeholder="us-east-1" value={form.region} onChange={(e) => set({ region: e.target.value })} />
        </Field>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Bucket">
          <Input spellCheck={false} autoComplete="off" placeholder="my-backups" value={form.bucket} onChange={(e) => set({ bucket: e.target.value })} />
        </Field>
        <Field label="Folder (optional)">
          <Input spellCheck={false} autoComplete="off" placeholder="selfchat" value={form.folder} onChange={(e) => set({ folder: e.target.value })} />
        </Field>
      </div>
      <KeyFields
        provider={form.provider}
        keys={{ accessKey: form.accessKey, secretKey: form.secretKey }}
        onChange={(k) => set(k)}
      />
      {p.note && <p className="text-[12.5px] leading-relaxed text-faint">{p.note}</p>}
    </div>
  );
}

function KeyFields({ provider: which, keys, onChange }: { provider: S3Form["provider"]; keys: S3Keys; onChange: (k: S3Keys) => void }) {
  const names = provider(which).keys;
  return (
    <>
      <Field label={names.access}>
        <Input
          spellCheck={false}
          autoComplete="off"
          className="font-mono"
          value={keys.accessKey}
          onChange={(e) => onChange({ ...keys, accessKey: e.target.value })}
        />
      </Field>
      <Field label={names.secret} hint="Kept in this device's key store, and nowhere else.">
        <Input
          type="password"
          autoComplete="new-password"
          className="font-mono"
          value={keys.secretKey}
          onChange={(e) => onChange({ ...keys, secretKey: e.target.value })}
        />
      </Field>
    </>
  );
}

/** What a connection test or a save said. */
function Answer({ ok, error }: { ok?: string | null; error?: unknown }) {
  if (error) {
    return (
      <p role="alert" className="text-[13px] leading-relaxed text-danger">
        {errorMessage(error)}
      </p>
    );
  }
  return ok ? (
    <p role="status" className="flex items-center gap-2 text-[13px] text-muted">
      <StatusDot state="ok" /> {ok}
    </p>
  ) : null;
}

/** Adding S3-compatible storage. What's typed goes when this closes. */
function AddS3({ onAdded }: { onAdded: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<S3Form>(EMPTY_FORM);
  const keys = { accessKey: form.accessKey, secretKey: form.secretKey };
  const test = useMutation({ mutationFn: () => api.testBackupStorage(formLocation(form), keys) });
  const add = useMutation({
    mutationFn: () => api.addBackupStorage(formLocation(form), keys, DAILY, KEEP),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: storagesKey });
      onAdded();
    },
  });
  const busy = test.isPending || add.isPending;
  const ready = formReady(form);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !busy) {
          test.reset();
          add.mutate();
        }
      }}
    >
      <S3Fields
        form={form}
        onChange={(f) => {
          setForm(f);
          test.reset();
          add.reset();
        }}
      />
      <Answer ok={test.isSuccess ? "Connected. The key can list, write, read and delete." : null} error={test.error ?? add.error} />
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          disabled={!ready || busy}
          onClick={() => {
            add.reset();
            test.mutate();
          }}
        >
          {test.isPending && <Spinner />}
          {test.isPending ? "Testing…" : "Test connection"}
        </Button>
        <Button type="submit" variant="primary" disabled={!ready || busy}>
          {add.isPending && <Spinner />}
          {add.isPending ? "Adding…" : "Add storage"}
        </Button>
      </div>
    </form>
  );
}

/**
 * Signing in with your own app: to add Google Drive or OneDrive, or (with
 * `storage`) to sign in to it from this device.
 */
function SignInForm({ kind, storage, onDone }: { kind: SignInKind; storage?: BackupStorage; onDone: () => void }) {
  const qc = useQueryClient();
  const saved = storage?.signIn?.clientId ?? null;
  const [client, setClient] = useState({ ...EMPTY_CLIENT, clientId: saved ?? "" });
  const signIn = useBackupSignIn();
  const ready = signInReady(kind, client, saved);
  const start = () =>
    signIn.start({
      kind,
      client,
      storage: storage?.id ?? null,
      then: async (done) => {
        if (!storage) await api.addSignedInStorage(done, DAILY, KEEP);
        await qc.invalidateQueries({ queryKey: storagesKey });
        onDone();
      },
    });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !signIn.busy) start();
      }}
    >
      {storage ? (
        <div className="flex flex-col gap-2">
          <p className="text-[12.5px] leading-relaxed text-muted">
            Use the same client ID as on your other devices: backups can only be seen by the app that made them.
          </p>
          <DocsLink path={SIGN_IN_STORAGE[kind].guide}>Step-by-step guide</DocsLink>
        </div>
      ) : (
        <SignInSteps kind={kind} />
      )}
      <SignInFields
        kind={kind}
        client={client}
        saved={saved}
        autoFocus={!TOUCH}
        onChange={(c) => {
          setClient(c);
          // What's waited for belongs to what was typed before.
          signIn.cancel();
        }}
      />
      <Answer error={signIn.error} />
      <AnimatePresence initial={false}>
        {signIn.page && (
          <motion.div key="waiting" {...collapse} className="overflow-hidden">
            <SignInWaiting page={signIn.page} onCancel={signIn.cancel} />
          </motion.div>
        )}
      </AnimatePresence>
      <div className="flex justify-end">
        <Button type="submit" variant="primary" disabled={!ready || signIn.busy}>
          {signIn.busy && !signIn.page && <Spinner />}
          Sign in
        </Button>
      </div>
    </form>
  );
}

const CHOICE_ICONS = { googleDrive: HardDrive, oneDrive: Cloud, s3: Database } as const;

/** Which storage to add, then what it needs. */
function AddStorage({ storages, onClose }: { storages: BackupStorage[]; onClose: () => void }) {
  const [kind, setKind] = useState<AddableKind | null>(null);
  return (
    <AnimatePresence mode="wait" initial={false}>
      {kind === null ? (
        <motion.div key="choose" {...slide} className={settingsList}>
          {ADD_CHOICES.map((choice) => {
            const Icon = CHOICE_ICONS[choice.value];
            // There's one of each storage you sign in to.
            const added = isSignInKind(choice.value) && storages.some((s) => s.kind === choice.value);
            return (
              <LinkRow
                key={choice.value}
                title={choice.label}
                detail={added ? "Already added. Sign in on its row." : choice.detail}
                icon={<Icon className="size-4" />}
                disabled={added}
                onClick={() => setKind(choice.value)}
              />
            );
          })}
        </motion.div>
      ) : (
        <motion.div key={kind} {...slide} className="flex flex-col gap-4">
          <div className="flex flex-col items-start gap-2">
            <Button size="sm" variant="ghost" className="-ml-2.5" onClick={() => setKind(null)}>
              <ArrowLeft /> Back
            </Button>
            <p className="text-[13px] leading-relaxed text-muted">
              {isSignInKind(kind) ? SIGN_IN_STORAGE[kind].description : "Keep locked backups in S3-compatible storage you already have."}
            </p>
          </div>
          {isSignInKind(kind) ? <SignInForm kind={kind} onDone={onClose} /> : <AddS3 onAdded={onClose} />}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function AddStorageDialog({ storages, open, onClose }: { storages: BackupStorage[]; open: boolean; onClose: () => void }) {
  // Everything typed is inside, so none of it stays after the dialog closes.
  return (
    <Dialog open={open} onClose={onClose} title="Add backup storage" description="Choose where your locked backups go." className="max-w-lg">
      <AddStorage storages={storages} onClose={onClose} />
    </Dialog>
  );
}

function SignInDialog({ storage, open, onClose }: { storage: BackupStorage; open: boolean; onClose: () => void }) {
  if (!isSignInKind(storage.kind)) return null;
  const { name } = SIGN_IN_STORAGE[storage.kind];
  return (
    <Dialog open={open} onClose={onClose} title={`Sign in to ${name}`} description={`Back up to ${name} from this device.`} className="max-w-lg">
      <SignInForm kind={storage.kind} storage={storage} onDone={onClose} />
    </Dialog>
  );
}

function KeysDialog({ storage, open, onClose }: { storage: BackupStorage; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [keys, setKeys] = useState<S3Keys>({ accessKey: "", secretKey: "" });
  const save = useMutation({
    mutationFn: () => api.setBackupKeys(storage.id, keys),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: storagesKey });
      onClose();
    },
  });
  const { reset } = save;
  useEffect(() => {
    if (open) return;
    setKeys({ accessKey: "", secretKey: "" });
    reset();
  }, [open, reset]);
  const ready = !!(keys.accessKey.trim() && keys.secretKey.trim());
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={storage.needsKeys ? "Enter keys" : "Change keys"}
      description={storage.s3 ? `The keys this device uses for ${storageTitle(storage.s3)}.` : undefined}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !save.isPending) save.mutate();
        }}
      >
        <KeyFields provider={storage.s3?.provider ?? "custom"} keys={keys} onChange={setKeys} />
        <Answer error={save.error} />
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={!ready || save.isPending}>
            {save.isPending && <Spinner />}
            {save.isPending ? "Testing…" : "Save keys"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** A time of day, saved once it's a whole time. */
function TimeField({ minute, onChange }: { minute: number; onChange: (minute: number) => void }) {
  const [text, setText] = useState(timeText(minute));
  useEffect(() => setText(timeText(minute)), [minute]);
  const save = () => {
    const next = timeMinute(text);
    if (next === null) setText(timeText(minute));
    else if (next !== minute) onChange(next);
  };
  return (
    <Input
      type="time"
      aria-label="Time"
      className="h-9 w-32 text-[13.5px]"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") save();
      }}
    />
  );
}

/** "Last backup …, 12 backups, 4.2 MB." */
function statusText(s: BackupStorage) {
  if (s.running) return "Backing up…";
  if (!s.lastBackupAt) return noBackupText(s);
  const parts = [`Last backup ${new Date(s.lastBackupAt).toLocaleString()}`];
  if (s.backups !== null && s.bytes !== null) {
    parts.push(`${s.backups} ${s.backups === 1 ? "backup" : "backups"}, ${formatSize(s.bytes).replace(" ", "\u00a0")}`);
  }
  return parts.join(", ");
}

function StorageCard({ storage: s, name }: { storage: BackupStorage; name: string }) {
  const qc = useQueryClient();
  /** Entering keys, or signing in. */
  const [settingUp, setSettingUp] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: storagesKey });
  const schedule = useMutation({
    mutationFn: ({ next, keep }: { next: BackupSchedule; keep: number | null }) => api.setBackupSchedule(s.id, next, keep),
    onSettled: refresh,
  });
  const now = useMutation({ mutationFn: () => api.backUpNow(s.id), onSettled: refresh });
  const remove = useMutation({ mutationFn: () => api.removeBackupStorage(s.id), onSettled: refresh });
  const disconnect = useMutation({ mutationFn: () => api.disconnectBackupStorage(s.id), onSettled: refresh });
  const change = (next: BackupSchedule) => schedule.mutate({ next, keep: s.keep });
  const when = s.schedule;
  const failed = schedule.error ?? now.error ?? remove.error ?? disconnect.error;
  const Icon = s.kind === "mailbox" ? Inbox : CHOICE_ICONS[s.kind];
  const setUp = setUpLabel(s);
  const note = setUpNote(s);
  return (
    <div role="group" aria-label={name} className={settingsList}>
      <Row title={name} picture={<Icon className="size-4 shrink-0 text-muted" />}
        detail={<span aria-live="polite">{statusText(s)}</span>}>
        {setUp ? (
          <Button size="sm" variant="primary" onClick={() => setSettingUp(true)}>
            {setUp}
          </Button>
        ) : (
          <Button size="sm" variant="ghost" disabled={s.running || now.isPending} onClick={() => now.mutate()}>
            {s.running && <Spinner />}
            Back up now
          </Button>
        )}
      </Row>
      <AnimatePresence initial={false}>
        {(s.error || failed) && (
          <motion.div key="error" {...collapse} className="overflow-hidden">
            <p role="alert" className="flex items-start gap-2 pb-3 text-[13px] leading-relaxed text-danger">
              <span className="mt-1.5 flex">
                <StatusDot state="warning" />
              </span>
              {failed ? errorMessage(failed) : s.error}
            </p>
          </motion.div>
        )}
      </AnimatePresence>
      {note && <SettingsNote className="pb-3">{note}</SettingsNote>}
      <Row title="When to back up" detail={scheduleDetail(when)}>
        <Select
          label={`When to back up to ${name}`}
          value={whenOf(when)}
          onChange={(v) => change(scheduleFor(v, when))}
          options={WHEN_OPTIONS}
        />
        {when.every === "week" && (
          <Select
            label="Day"
            value={when.weekday}
            onChange={(weekday) => change({ ...when, weekday })}
            options={WEEKDAYS.map((label, value) => ({ value, label }))}
          />
        )}
        {(when.every === "day" || when.every === "week") && <TimeField minute={when.minute} onChange={(minute) => change({ ...when, minute })} />}
        {when.every === "sync" && (
          <Select
            label="At most"
            value={when.minutes}
            onChange={(minutes) => change({ every: "sync", minutes })}
            options={SYNC_OPTIONS.map((o) => ({ value: o.value, label: `At most ${o.label.toLowerCase()}` }))}
          />
        )}
      </Row>
      {s.keep !== null && (
        <Row
          title="Backups to keep"
          detail={
            s.kind === "mailbox"
              ? "Your mailbox server deletes older ones."
              : when.every === "sync"
                ? "Every one from the last day, then one a day for this long."
                : "Older ones are deleted from the storage."
          }
        >
          <Select
            label={`Backups to keep in ${name}`}
            value={s.keep}
            onChange={(keep) => schedule.mutate({ next: when, keep })}
            options={keepOptions(s.keep, when, s.kind === "mailbox")}
          />
        </Row>
      )}
      {s.kind !== "mailbox" && (
        <div className="flex flex-wrap items-center justify-end gap-2 py-3">
          {s.s3 && !s.needsKeys && (
            <Button size="sm" variant="ghost" onClick={() => setSettingUp(true)}>
              Change keys
            </Button>
          )}
          {s.signIn?.signedIn && (
            <Button
              size="sm"
              variant="ghost"
              disabled={disconnect.isPending}
              onClick={() => {
                if (confirm(`Disconnect ${name} on this device? The backups there stay, and your other devices stay signed in.`)) {
                  disconnect.mutate();
                }
              }}
            >
              <LogOut /> Disconnect
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="text-danger"
            disabled={remove.isPending}
            onClick={() => {
              if (confirm(`Remove ${name} from all your devices? The backups already in it stay there.`)) remove.mutate();
            }}
          >
            <Trash2 /> Remove
          </Button>
          {s.s3 ? (
            <KeysDialog storage={s} open={settingUp} onClose={() => setSettingUp(false)} />
          ) : (
            <SignInDialog storage={s} open={settingUp} onClose={() => setSettingUp(false)} />
          )}
        </div>
      )}
    </div>
  );
}

/** The "Backup storage" part of Settings › Backups. */
export function BackupStorageList() {
  const storages = useBackupStorages().data;
  const name = useStorageName();
  const [adding, setAdding] = useState(false);
  if (!storages) return null;
  return (
    <div>
      <div className="mb-3 flex min-h-7 items-center gap-3">
        <h4 className={settingsHeading}>Backup storage</h4>
        {storages.length > 0 && (
          <Button size="sm" className="ml-auto" onClick={() => setAdding(true)}>
            <Plus /> Add storage
          </Button>
        )}
      </div>
      {storages.length === 0 ? (
        <SettingsEmpty icon={<Cloud />} title="No backup storage yet"
          detail="Add storage you already have, or a mailbox server, so a new device can get your chats back.">
          <Button variant="primary" className="mt-4" onClick={() => setAdding(true)}>
            <Plus /> Add storage
          </Button>
        </SettingsEmpty>
      ) : (
        <div className="flex flex-col gap-6">
          {storages.map((s) => (
            <StorageCard key={s.id} storage={s} name={name(s)} />
          ))}
        </div>
      )}
      <AddStorageDialog storages={storages} open={adding} onClose={() => setAdding(false)} />
    </div>
  );
}
