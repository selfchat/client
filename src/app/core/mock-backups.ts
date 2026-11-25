/**
 * Backup storage in the browser preview: nothing leaves the browser and no
 * keys are kept. `?demo` has a mailbox and one storage added; `?demo=servers`
 * also shows one that needs its keys and one that fails; `?demo=none` has
 * none. A key containing "wrong", a bucket called "missing" or "readonly"
 * fails like the real thing, and a bucket called "empty" has no backups.
 */
import type { BackupSchedule, BackupStorage, CoreEvent, Mailbox, Profile, S3Keys, S3Location } from "./bindings";
import type { CoreApi } from "./api";
import { CoreError } from "./errors";

const HOUR = 3600 * 1000;
const STARTED = Date.now();
const DAILY: BackupSchedule = { every: "day", minute: 180 };

let added: BackupStorage[] = [];
/** What each mailbox shows, by its id, once something changed. */
const mailboxes = new Map<string, Partial<BackupStorage>>();

function s3(id: string, location: S3Location, rest: Partial<BackupStorage> = {}): BackupStorage {
  return {
    id,
    kind: "s3",
    s3: location,
    schedule: DAILY,
    keep: 7,
    lastBackupAt: null,
    bytes: null,
    backups: null,
    error: null,
    running: false,
    needsKeys: false,
    ...rest,
  };
}

/** Starts the preview's backup storage over, for a demo. */
export function demoBackups(scenario: string | null, now: number) {
  mailboxes.clear();
  added = [];
  if (scenario === "none") return;
  const b2: S3Location = {
    provider: "backblazeB2",
    endpoint: "https://s3.us-west-004.backblazeb2.com",
    region: "us-west-004",
    bucket: "alice-backups",
    folder: "",
  };
  added.push(s3("demo-b2", b2, { lastBackupAt: now - 3 * HOUR, bytes: 4_400_000, backups: 7 }));
  if (scenario !== "servers") return;
  added.push(
    s3(
      "demo-r2",
      { provider: "cloudflareR2", endpoint: "https://abc123.r2.cloudflarestorage.com", region: "auto", bucket: "chats", folder: "selfchat" },
      { needsKeys: true, schedule: { every: "sync", minutes: 60 } },
    ),
    s3(
      "demo-nas",
      { provider: "custom", endpoint: "http://nas.local:9000", region: "us-east-1", bucket: "selfchat", folder: "" },
      {
        schedule: { every: "week", weekday: 6, minute: 1200 },
        lastBackupAt: now - 12 * 24 * HOUR,
        bytes: 1_900_000,
        backups: 3,
        error: "This key can't write to the bucket. It may be read-only: give it list, read, write and delete access.",
      },
    ),
  );
}

function check(location: S3Location, keys: S3Keys) {
  if (keys.accessKey.includes("wrong") || keys.secretKey.includes("wrong")) {
    throw new CoreError("The access key or secret key is wrong.");
  }
  if (location.bucket === "missing") {
    throw new CoreError("There's no bucket called “missing” there. Check the bucket name, region and endpoint.");
  }
  if (location.bucket === "readonly") {
    throw new CoreError("This key can't write to the bucket. It may be read-only: give it list, read, write and delete access.");
  }
}

const wait = (ms = 600) => new Promise<void>((r) => setTimeout(r, ms));

type BackupApi = Pick<
  CoreApi,
  | "backupStorages"
  | "backUpNow"
  | "testBackupStorage"
  | "addBackupStorage"
  | "setBackupSchedule"
  | "setBackupKeys"
  | "removeBackupStorage"
  | "findStorageBackups"
  | "restoreFromStorage"
>;

export function backupMocks(preview: {
  mailboxes: () => Mailbox[];
  emit: (e: CoreEvent) => void;
  restore: (words: string) => Promise<Profile>;
}): BackupApi {
  const mailboxRow = (m: Mailbox): BackupStorage => ({
    id: m.id,
    kind: "mailbox",
    s3: null,
    schedule: DAILY,
    keep: null,
    lastBackupAt: m.online ? STARTED - 5 * HOUR : null,
    bytes: m.online ? 1_250_000 : null,
    backups: m.online ? 3 : null,
    error: m.online ? null : "Couldn't reach your mailbox: it took too long.",
    running: false,
    needsKeys: false,
    ...mailboxes.get(m.id),
  });
  const all = () => [...preview.mailboxes().map(mailboxRow), ...added];
  const change = (id: string, patch: Partial<BackupStorage>) => {
    if (added.some((s) => s.id === id)) added = added.map((s) => (s.id === id ? { ...s, ...patch } : s));
    else mailboxes.set(id, { ...mailboxes.get(id), ...patch });
    preview.emit({ kind: "backups" });
  };
  const backUp = (s: BackupStorage) => {
    change(s.id, { running: true });
    setTimeout(() => {
      const row = all().find((x) => x.id === s.id);
      if (!row) return;
      // The storage that fails keeps failing.
      if (row.id === "demo-nas") return change(s.id, { running: false });
      const backups = Math.min((row.backups ?? 0) + 1, row.keep ?? 3);
      change(s.id, { running: false, error: null, lastBackupAt: Date.now(), backups, bytes: backups * 640_000 });
    }, 1800);
  };
  const add = (location: S3Location, schedule: BackupSchedule, keep: number) => {
    const id = crypto.randomUUID();
    added = [...added, s3(id, location, { schedule, keep })];
    preview.emit({ kind: "backups" });
    return id;
  };
  return {
    backupStorages: async () => structuredClone(all()),
    async backUpNow(id) {
      all()
        .filter((s) => !s.needsKeys && (id === null || s.id === id))
        .forEach(backUp);
    },
    async testBackupStorage(location, keys) {
      await wait();
      check(location, keys);
    },
    async addBackupStorage(location, keys, schedule, keep) {
      await wait();
      check(location, keys);
      const id = add(location, schedule, keep);
      if (schedule.every !== "manual") backUp(all().find((s) => s.id === id)!);
      return id;
    },
    async setBackupSchedule(id, schedule, keep) {
      change(id, keep === null ? { schedule } : { schedule, keep });
    },
    async setBackupKeys(id, keys) {
      await wait();
      const row = added.find((s) => s.id === id);
      if (row?.s3) check(row.s3, keys);
      change(id, { needsKeys: false, error: null });
    },
    async removeBackupStorage(id) {
      added = added.filter((s) => s.id !== id);
      preview.emit({ kind: "backups" });
    },
    async findStorageBackups(words, location, keys) {
      await wait();
      if (words.trim().split(/\s+/).length !== 24) {
        throw new CoreError("Those recovery words don't look right. Check each word and try again.");
      }
      check(location, keys);
      if (location.bucket === "empty") return [];
      const now = Date.now();
      return [3, 27, 51].map((hours, i) => ({ name: `preview-${i}`, at: now - hours * HOUR, size: 640_000 - i * 9_000 }));
    },
    async restoreFromStorage(words, location) {
      const profile = await preview.restore(words);
      added = [];
      add(location, DAILY, 7);
      return profile;
    },
  };
}
