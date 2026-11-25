/**
 * Restoring from your backup storage on a new device: say where it is, then
 * pick one of the backups there. Each kind of storage has its own first step
 * (details to type, or later a sign-in) and the same list after it.
 */
import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button, Spinner, cn } from "@selfchat/ui";
import { api, errorMessage, type FoundBackup, type S3Keys, type S3Location } from "../core/api";
import { EMPTY_FORM, formLocation, formReady, type S3Form } from "../lib/backup-storage";
import { formatSize } from "../lib/images";
import { S3Fields } from "./backup-storage";

/** The backup to restore, the words it was found with and how to reach it. */
export type PickedBackup = { words: string; location: S3Location; keys: S3Keys; backup: string };

export function RestoreFromStorage({
  words,
  ready,
  picked,
  onPick,
}: {
  words: string;
  /** All the recovery words are typed. */
  ready: boolean;
  picked: PickedBackup | null;
  onPick: (b: PickedBackup | null) => void;
}) {
  const [form, setForm] = useState<S3Form>(EMPTY_FORM);
  const find = useMutation({
    mutationFn: async (asked: { words: string; location: S3Location; keys: S3Keys }) => ({
      ...asked,
      backups: await api.findStorageBackups(asked.words, asked.location, asked.keys),
    }),
    onSuccess: ({ backups, ...at }) => onPick(backups[0] ? { ...at, backup: backups[0].name } : null),
  });
  // Closing this part (another source picked) forgets what was chosen.
  useEffect(() => () => onPick(null), [onPick]);
  // What was found belongs to the words it was found with.
  const found = find.data?.words === words ? find.data : null;
  const canFind = ready && formReady(form) && !find.isPending;
  const look = () => {
    if (!canFind) return;
    onPick(null);
    find.mutate({ words, location: formLocation(form), keys: { accessKey: form.accessKey, secretKey: form.secretKey } });
  };
  return (
    <div
      className="flex flex-col gap-4 rounded-2xl border border-line bg-surface p-4"
      onKeyDown={(e) => {
        // Enter in a field looks for backups; it doesn't send the whole form.
        if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
          e.preventDefault();
          look();
        }
      }}
    >
      <S3Fields
        form={form}
        onChange={(f) => {
          setForm(f);
          onPick(null);
          find.reset();
        }}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" disabled={!canFind} onClick={look}>
          {find.isPending && <Spinner />}
          {find.isPending ? "Looking…" : "Find backups"}
        </Button>
        {!ready && <span className="text-[12.5px] text-faint">Enter your 24 recovery words first.</span>}
      </div>
      {find.error && (
        <p role="alert" className="text-[13px] leading-relaxed text-danger">
          {errorMessage(find.error)}
        </p>
      )}
      {found && found.backups.length === 0 && (
        <p role="status" className="text-[13px] leading-relaxed text-muted">
          No backups for these recovery words are there. Check the bucket, the folder and your words.
        </p>
      )}
      {found && found.backups.length > 0 && (
        <BackupList
          backups={found.backups}
          picked={picked?.backup ?? null}
          onPick={(backup) => onPick({ words: found.words, location: found.location, keys: found.keys, backup })}
        />
      )}
    </div>
  );
}

/** The backups found, newest first. */
function BackupList({ backups, picked, onPick }: { backups: FoundBackup[]; picked: string | null; onPick: (name: string) => void }) {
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
