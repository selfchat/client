/**
 * Settings › Backups › Backup storage: your mailboxes and the storage you
 * add, each with when to back up, how it's going and Back up now. The fields
 * for S3-compatible storage are shared with the restore screen.
 */
import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { Cloud, Inbox, Plus, Trash2 } from "lucide-react";
import { Button, Dialog, Field, Input, Select, Spinner, StatusDot, collapse } from "@selfchat/ui";
import { api, errorMessage, type BackupSchedule, type BackupStorage, type S3Keys } from "../core/api";
import { useMailboxes } from "../core/queries";
import { formatSize } from "../lib/images";
import { mailboxName } from "../lib/mailboxes";
import {
  EMPTY_FORM,
  PROVIDERS,
  SYNC_OPTIONS,
  WEEKDAYS,
  WHEN_OPTIONS,
  formLocation,
  formReady,
  keepOptions,
  provider,
  scheduleDetail,
  scheduleFor,
  storageTitle,
  timeMinute,
  timeText,
  whenOf,
  type S3Form,
} from "../lib/backup-storage";

export const storagesKey = ["backup-storages"] as const;

/** Your backup storage. Also checked every few seconds, for progress. */
export function useBackupStorages() {
  return useQuery({ queryKey: storagesKey, queryFn: () => api.backupStorages(), refetchInterval: 5_000 });
}

/** A mailbox's or an added storage's name. */
function useStorageName() {
  const mailboxes = useMailboxes().data ?? [];
  return (s: BackupStorage) => {
    if (s.s3) return storageTitle(s.s3);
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
      <div className="flex items-center justify-between gap-4">
        <span className="text-[13px] font-medium text-muted">Provider</span>
        <Select
          label="Provider"
          value={form.provider}
          // The region or account ID of one provider means nothing to another.
          onChange={(v) => set({ provider: v, place: "", region: "" })}
          options={PROVIDERS.map(({ value, label }) => ({ value, label }))}
          className="min-w-[14rem]"
        />
      </div>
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

function AddStorageDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<S3Form>(EMPTY_FORM);
  const keys = { accessKey: form.accessKey, secretKey: form.secretKey };
  const test = useMutation({ mutationFn: () => api.testBackupStorage(formLocation(form), keys) });
  const add = useMutation({
    mutationFn: () => api.addBackupStorage(formLocation(form), keys, { every: "day", minute: 180 }, 7),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: storagesKey });
      onClose();
    },
  });
  // Nothing typed (keys least of all) stays after the dialog closes.
  const { reset: resetTest } = test;
  const { reset: resetAdd } = add;
  useEffect(() => {
    if (open) return;
    setForm(EMPTY_FORM);
    resetTest();
    resetAdd();
  }, [open, resetTest, resetAdd]);
  const busy = test.isPending || add.isPending;
  const ready = formReady(form);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add backup storage"
      description="Keep locked backups in S3-compatible storage you already have."
      className="max-w-lg"
    >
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

/** One line: a label on the left, its controls on the right. */
function Line({ title, detail, children }: { title: string; detail?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line py-3">
      <div className="min-w-[12rem] flex-1">
        <div className="font-medium">{title}</div>
        {detail && <div className="mt-0.5 text-[12.5px] leading-relaxed text-faint">{detail}</div>}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">{children}</div>
    </div>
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
  if (!s.lastBackupAt) return s.needsKeys ? "Added on another device." : "Not backed up yet.";
  const parts = [`Last backup ${new Date(s.lastBackupAt).toLocaleString()}`];
  if (s.backups !== null && s.bytes !== null) {
    parts.push(`${s.backups} ${s.backups === 1 ? "backup" : "backups"}, ${formatSize(s.bytes)}`);
  }
  return `${parts.join(" · ")}`;
}

function StorageCard({ storage: s, name }: { storage: BackupStorage; name: string }) {
  const qc = useQueryClient();
  const [keys, setKeys] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: storagesKey });
  const schedule = useMutation({
    mutationFn: ({ next, keep }: { next: BackupSchedule; keep: number | null }) => api.setBackupSchedule(s.id, next, keep),
    onSettled: refresh,
  });
  const now = useMutation({ mutationFn: () => api.backUpNow(s.id), onSettled: refresh });
  const remove = useMutation({ mutationFn: () => api.removeBackupStorage(s.id), onSettled: refresh });
  const change = (next: BackupSchedule) => schedule.mutate({ next, keep: s.keep });
  const when = s.schedule;
  const failed = schedule.error ?? now.error ?? remove.error;
  const Icon = s.kind === "mailbox" ? Inbox : Cloud;
  return (
    <div role="group" aria-label={name} className="rounded-2xl border border-line bg-surface px-4">
      <div className="flex items-center gap-3 py-3.5">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-muted">
          <Icon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{name}</div>
          <div className="mt-0.5 text-[12.5px] leading-relaxed text-faint" aria-live="polite">
            {statusText(s)}
          </div>
        </div>
        {s.needsKeys ? (
          <Button size="sm" variant="primary" onClick={() => setKeys(true)}>
            Enter keys
          </Button>
        ) : (
          <Button size="sm" variant="ghost" disabled={s.running || now.isPending} onClick={() => now.mutate()}>
            {s.running && <Spinner />}
            Back up now
          </Button>
        )}
      </div>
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
      {s.needsKeys && (
        <p className="border-t border-line py-3 text-[12.5px] leading-relaxed text-faint">
          Keys stay on the device you type them on. Enter them to back up from this device too.
        </p>
      )}
      <Line title="When to back up" detail={scheduleDetail(when)}>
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
      </Line>
      {s.keep !== null && (
        <Line
          title="Backups to keep"
          detail={
            when.every === "sync"
              ? "Every one from the last day, then one a day for this long."
              : "Older ones are deleted from the storage."
          }
        >
          <Select
            label={`Backups to keep in ${name}`}
            value={s.keep}
            onChange={(keep) => schedule.mutate({ next: when, keep })}
            options={keepOptions(s.keep, when)}
          />
        </Line>
      )}
      {s.s3 && (
        <div className="flex items-center justify-end gap-2 border-t border-line py-2.5">
          {!s.needsKeys && (
            <Button size="sm" variant="ghost" onClick={() => setKeys(true)}>
              Change keys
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
          <KeysDialog storage={s} open={keys} onClose={() => setKeys(false)} />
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
      <div className="mb-2 flex min-h-7 items-center gap-3 px-1">
        <h4 className="text-[12px] font-medium tracking-wide text-muted uppercase">Backup storage</h4>
        {storages.length > 0 && (
          <Button size="sm" className="ml-auto" onClick={() => setAdding(true)}>
            <Plus /> Add storage
          </Button>
        )}
      </div>
      {storages.length === 0 ? (
        <div className="flex flex-col items-center rounded-2xl border border-line bg-surface px-6 py-9 text-center">
          <span className="flex size-11 items-center justify-center rounded-[14px] border border-line text-muted">
            <Cloud className="size-5" />
          </span>
          <div className="mt-3 font-medium">No backup storage yet</div>
          <p className="mt-1 max-w-[46ch] text-[13px] leading-relaxed text-muted">
            Add storage you already have, or a mailbox server, so a new device can get your chats back.
          </p>
          <Button variant="primary" className="mt-4" onClick={() => setAdding(true)}>
            <Plus /> Add storage
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {storages.map((s) => (
            <StorageCard key={s.id} storage={s} name={name(s)} />
          ))}
        </div>
      )}
      <AddStorageDialog open={adding} onClose={() => setAdding(false)} />
    </div>
  );
}
