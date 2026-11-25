/**
 * Backup storage in the browser preview: nothing leaves the browser and no
 * keys are kept. `?demo` has a mailbox and one storage added; `?demo=servers`
 * also shows one that needs its keys, one that fails, Google Drive signed out
 * after 7 days and OneDrive added on another device; `?demo=none` has none.
 * A key containing "wrong", a bucket called "missing" or "readonly" fails
 * like the real thing, and a bucket called "empty" has no backups.
 *
 * Signing in opens nothing and succeeds after a few seconds. For Google, any
 * client ID ending in .apps.googleusercontent.com works; one containing
 * "wrong" is unknown, "deny" isn't allowed in, and "empty" has no backups.
 * For OneDrive, any ID like 00000000-0000-0000-0000-000000000000 works; one
 * starting "dddddddd" isn't allowed in, and "eeeeeeee" has no backups.
 */
import type {
  BackupSchedule,
  BackupStorage,
  BackupStorageKind,
  CoreEvent,
  Mailbox,
  Profile,
  S3Keys,
  S3Location,
  SignInClient,
} from "./bindings";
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
    signIn: null,
    ...rest,
  };
}

type SignInKind = Extract<BackupStorageKind, "googleDrive" | "oneDrive">;

const SIGNED_IN_IDS: Record<SignInKind, string> = { googleDrive: "google-drive", oneDrive: "onedrive" };

/** Storage you sign in to. */
function signedInStorage(kind: SignInKind, clientId: string | null, rest: Partial<BackupStorage> = {}): BackupStorage {
  return {
    ...s3(SIGNED_IN_IDS[kind], { provider: "custom", endpoint: "", region: "", bucket: "", folder: "" }),
    kind,
    s3: null,
    signIn: { signedIn: true, ended: false, clientId },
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
    signedInStorage("googleDrive", "123456789012-example.apps.googleusercontent.com", {
      lastBackupAt: now - 8 * 24 * HOUR,
      bytes: 2_600_000,
      backups: 5,
      needsKeys: true,
      signIn: { signedIn: false, ended: true, clientId: "123456789012-example.apps.googleusercontent.com" },
      error:
        "Google signed selfchat out after 7 days, as it does while your Google project is in Testing. Choose Publish app in your Google project, then Sign in again.",
    }),
    signedInStorage("oneDrive", null, { needsKeys: true, signIn: { signedIn: false, ended: false, clientId: null } }),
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

/** The checks the app makes before the browser opens; gives the client ID. */
function checkClient(kind: SignInKind, client: SignInClient, saved: string | null): string {
  const id = client.clientId.trim() || saved || "";
  if (!id) throw new CoreError("Paste your client ID first.");
  if (kind === "googleDrive") {
    if (!id.endsWith(".apps.googleusercontent.com")) {
      throw new CoreError("Paste the client ID from your Google project. It ends in .apps.googleusercontent.com.");
    }
    if (!client.clientSecret.trim() && id !== saved) throw new CoreError("Paste the client secret too, without spaces.");
  } else if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
    throw new CoreError(
      "Paste the Application (client) ID from your app registration, like 00000000-0000-0000-0000-000000000000.",
    );
  }
  return id;
}

/** Why the preview's sign-in page doesn't let this client in, if it doesn't. */
function turnedDown(kind: SignInKind, clientId: string): string | null {
  if (kind === "googleDrive" && clientId.includes("wrong")) {
    return "Google doesn't know that client ID and secret. Check both, and that the client is a Desktop app.";
  }
  if (clientId.includes("deny") || clientId.startsWith("dddddddd")) return "selfchat wasn't allowed in. Sign in again and allow it.";
  return null;
}

type BackupApi = Pick<
  CoreApi,
  | "backupStorages"
  | "backUpNow"
  | "testBackupStorage"
  | "addBackupStorage"
  | "setBackupSchedule"
  | "setBackupKeys"
  | "removeBackupStorage"
  | "startBackupSignIn"
  | "openSignInPage"
  | "finishBackupSignIn"
  | "cancelBackupSignIn"
  | "addSignedInStorage"
  | "disconnectBackupStorage"
  | "findStorageBackups"
  | "restoreFromStorage"
  | "findSignedInBackups"
  | "restoreFromSignedIn"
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
    signIn: null,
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
  /** The sign-in going on, or done and waiting to be used. */
  let signing: {
    id: string;
    kind: SignInKind;
    storage: string | null;
    clientId: string;
    done: boolean;
    stop?: (e: Error) => void;
  } | null = null;
  const stopSigningIn = () => {
    signing?.stop?.(new CoreError("Sign-in cancelled."));
    signing = null;
  };
  const finished = (id: string) => {
    if (signing?.id !== id || !signing.done) throw new CoreError("That sign-in is over. Choose Sign in again.");
    return signing;
  };
  const checkWords = (words: string) => {
    if (words.trim().split(/\s+/).length !== 24) {
      throw new CoreError("Those recovery words don't look right. Check each word and try again.");
    }
  };
  const someBackups = () => {
    const now = Date.now();
    return [3, 27, 51].map((hours, i) => ({ name: `preview-${i}`, at: now - hours * HOUR, size: 640_000 - i * 9_000 }));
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
    async startBackupSignIn(kind, client, storage) {
      if (kind !== "googleDrive" && kind !== "oneDrive") throw new CoreError("That backup storage isn't there any more.");
      const saved = all().find((s) => s.id === storage)?.signIn?.clientId ?? null;
      const clientId = checkClient(kind, client, saved);
      stopSigningIn();
      const id = crypto.randomUUID();
      signing = { id, kind, storage, clientId, done: false };
      // Nowhere real: the preview signs in by itself.
      return { id, url: "https://example.com/sign-in-preview" };
    },
    async openSignInPage() {},
    async finishBackupSignIn(id) {
      const mine = signing;
      if (mine?.id !== id) throw new CoreError("That sign-in is over. Choose Sign in again.");
      await new Promise<void>((resolve, reject) => {
        mine.stop = reject;
        setTimeout(resolve, 3500);
      });
      const refused = turnedDown(mine.kind, mine.clientId);
      if (refused) {
        signing = null;
        throw new CoreError(refused);
      }
      mine.done = true;
      if (mine.storage === null) return;
      signing = null;
      change(mine.storage, { needsKeys: false, error: null, signIn: { signedIn: true, ended: false, clientId: mine.clientId } });
      const row = all().find((s) => s.id === mine.storage);
      if (row && row.schedule.every !== "manual") backUp(row);
    },
    async cancelBackupSignIn(id) {
      if (signing?.id === id) stopSigningIn();
    },
    async addSignedInStorage(signIn, schedule, keep) {
      const { kind, clientId } = finished(signIn);
      if (added.some((s) => s.kind === kind)) {
        throw new CoreError("That's in your backup storage already. Choose Sign in on it.");
      }
      const row = signedInStorage(kind, clientId, { schedule, keep });
      added = [...added, row];
      signing = null;
      preview.emit({ kind: "backups" });
      if (schedule.every !== "manual") backUp(row);
      return row.id;
    },
    async disconnectBackupStorage(id) {
      const row = added.find((s) => s.id === id);
      if (!row?.signIn) throw new CoreError("That backup storage isn't there any more.");
      change(id, { needsKeys: true, error: null, signIn: { ...row.signIn, signedIn: false, ended: false } });
    },
    async findStorageBackups(words, location, keys) {
      await wait();
      checkWords(words);
      check(location, keys);
      return location.bucket === "empty" ? [] : someBackups();
    },
    async findSignedInBackups(words, signIn) {
      await wait();
      checkWords(words);
      const { clientId } = finished(signIn);
      return clientId.includes("empty") || clientId.startsWith("eeeeeeee") ? [] : someBackups();
    },
    async restoreFromSignedIn(words, signIn) {
      const { kind, clientId } = finished(signIn);
      const profile = await preview.restore(words);
      added = [signedInStorage(kind, clientId)];
      signing = null;
      preview.emit({ kind: "backups" });
      return profile;
    },
    async restoreFromStorage(words, location) {
      const profile = await preview.restore(words);
      added = [];
      add(location, DAILY, 7);
      return profile;
    },
  };
}
