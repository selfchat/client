/**
 * The words and choices for backup storage: what each provider's endpoint
 * looks like, the steps to sign in to Google Drive and OneDrive with your own
 * app, and the "When to back up" choices. No UI here, so it's tested with
 * node (`pnpm test:ui`).
 */
import type { BackupSchedule, BackupStorage, BackupStorageKind, S3Location, S3Provider, SignInClient } from "../core/bindings";

export type Provider = {
  value: S3Provider;
  label: string;
  /** What fills the endpoint: the region, the account ID, or nothing (you type it). */
  asks: "region" | "account" | "endpoint";
  placeholder: string;
  /** The endpoint for what was typed, or "" until there is something. */
  endpoint: (typed: string) => string;
  /** What the provider calls the two keys, when it differs. */
  keys: { access: string; secret: string };
  /** Something to do on the provider's side. */
  note?: string;
};

const filled = (typed: string, url: (t: string) => string) => {
  const t = typed.trim();
  return /^[A-Za-z0-9-]+$/.test(t) ? url(t) : "";
};

const PLAIN_KEYS = { access: "Access key ID", secret: "Secret access key" };

export const PROVIDERS: readonly Provider[] = [
  {
    value: "backblazeB2",
    label: "Backblaze B2",
    asks: "region",
    placeholder: "us-west-004",
    endpoint: (t) => filled(t, (r) => `https://s3.${r}.backblazeb2.com`),
    keys: { access: "keyID", secret: "applicationKey" },
    note: "In Backblaze, set the bucket to keep only the last version of files, so deleted backups stop taking space.",
  },
  {
    value: "amazonS3",
    label: "Amazon S3",
    asks: "region",
    placeholder: "us-east-1",
    endpoint: (t) => filled(t, (r) => `https://s3.${r}.amazonaws.com`),
    keys: PLAIN_KEYS,
  },
  {
    value: "cloudflareR2",
    label: "Cloudflare R2",
    asks: "account",
    placeholder: "Your account ID",
    endpoint: (t) => filled(t, (a) => `https://${a}.r2.cloudflarestorage.com`),
    keys: PLAIN_KEYS,
  },
  {
    value: "wasabi",
    label: "Wasabi",
    asks: "region",
    placeholder: "us-east-1",
    endpoint: (t) => filled(t, (r) => `https://s3.${r}.wasabisys.com`),
    keys: PLAIN_KEYS,
  },
  {
    value: "custom",
    label: "Other S3-compatible",
    asks: "endpoint",
    placeholder: "https://s3.example.com",
    endpoint: (t) => t.trim(),
    keys: PLAIN_KEYS,
  },
];

export function provider(value: S3Provider): Provider {
  return PROVIDERS.find((p) => p.value === value) ?? PROVIDERS[PROVIDERS.length - 1]!;
}

/** What the "Add backup storage" form holds. */
export type S3Form = {
  provider: S3Provider;
  /** The region, account ID or endpoint, whichever the provider asks for. */
  place: string;
  /** For a custom endpoint, its region (optional). */
  region: string;
  bucket: string;
  folder: string;
  accessKey: string;
  secretKey: string;
};

export const EMPTY_FORM: S3Form = {
  provider: "backblazeB2",
  place: "",
  region: "",
  bucket: "",
  folder: "",
  accessKey: "",
  secretKey: "",
};

/** The location the form describes. */
export function formLocation(f: S3Form): S3Location {
  const p = provider(f.provider);
  return {
    provider: p.value,
    endpoint: p.endpoint(f.place),
    region: p.asks === "region" ? f.place.trim() : p.asks === "account" ? "auto" : f.region.trim(),
    bucket: f.bucket.trim(),
    folder: f.folder.trim(),
  };
}

/** Whether there's enough typed to try the connection. */
export function formReady(f: S3Form): boolean {
  const at = formLocation(f);
  return !!(at.endpoint && at.bucket && f.accessKey.trim() && f.secretKey.trim());
}

/** "Backblaze B2 · my-bucket", or the host for a custom endpoint. */
export function storageTitle(at: S3Location): string {
  const path = at.folder ? `${at.bucket}/${at.folder}` : at.bucket;
  if (at.provider !== "custom") return `${provider(at.provider).label} · ${path}`;
  const host = at.endpoint.replace(/^[a-z]+:\/\//i, "").replace(/\/.*$/, "");
  return `${host} · ${path}`;
}

/** Storage you sign in to, with your own app. */
export type SignInKind = Extract<BackupStorageKind, "googleDrive" | "oneDrive">;

/** The kinds of storage you can add. */
export type AddableKind = Exclude<BackupStorageKind, "mailbox">;

export type SignInStorage = {
  name: string;
  /** Under the title when adding it. */
  description: string;
  /** What its own pages call the client ID. */
  idLabel: string;
  idPlaceholder: string;
  /** Whether there's a client secret to paste too. */
  secret: boolean;
  /** What to do on its side first, in short. */
  steps: readonly string[];
  /** Its part of the backups guide. */
  guide: string;
};

export const SIGN_IN_STORAGE: Record<SignInKind, SignInStorage> = {
  googleDrive: {
    name: "Google Drive",
    description: "Keep locked backups in your Google Drive, with your own Google app.",
    idLabel: "Client ID",
    idPlaceholder: "123456789012-example.apps.googleusercontent.com",
    secret: true,
    steps: [
      "In the Google Cloud console, create a project and turn on the Google Drive API.",
      "Set up the consent screen: app name selfchat, External, the drive.appdata scope, and yourself as a test user.",
      "Create an OAuth client of type Desktop app, then choose Publish app.",
      "Paste its client ID and secret here and sign in. If Google says it hasn't verified this app, choose Advanced › Go to selfchat.",
    ],
    guide: "mailboxes/backups#google-drive",
  },
  oneDrive: {
    name: "OneDrive",
    description: "Keep locked backups in your OneDrive, with your own Microsoft app.",
    idLabel: "Application (client) ID",
    idPlaceholder: "00000000-0000-0000-0000-000000000000",
    secret: false,
    steps: [
      "In the Microsoft Entra admin center, add an app registration named selfchat, for accounts in any organizational directory and personal Microsoft accounts.",
      "Under Authentication, add Mobile and desktop applications with the redirect http://localhost, and turn on Allow public client flows.",
      "Under API permissions, add the Microsoft Graph delegated permissions Files.ReadWrite.AppFolder and offline_access.",
      "Paste its Application (client) ID here and sign in.",
    ],
    guide: "mailboxes/backups#onedrive",
  },
};

/** The choices when adding storage, and when restoring from it. */
export const ADD_CHOICES: readonly { value: AddableKind; label: string; detail: string }[] = [
  { value: "googleDrive", label: "Google Drive", detail: "Your Google account, with your own Google app." },
  { value: "oneDrive", label: "OneDrive", detail: "Your Microsoft account, with your own Microsoft app." },
  { value: "s3", label: "S3-compatible storage", detail: "A bucket from a storage provider, or on your own server." },
];

export function isSignInKind(kind: BackupStorageKind): kind is SignInKind {
  return kind === "googleDrive" || kind === "oneDrive";
}

export const EMPTY_CLIENT: SignInClient = { clientId: "", clientSecret: "" };

/**
 * Whether there's enough typed to sign in. `saved` is the client ID already
 * on this device, whose secret needn't be typed again.
 */
export function signInReady(kind: SignInKind, client: SignInClient, saved: string | null): boolean {
  const id = client.clientId.trim();
  if (!id) return false;
  return !SIGN_IN_STORAGE[kind].secret || !!client.clientSecret.trim() || id === saved;
}

type SetUp = Pick<BackupStorage, "kind" | "needsKeys" | "signIn">;

/** The button on storage this device can't back up to yet, if it's one. */
export function setUpLabel(s: SetUp): "Enter keys" | "Sign in" | "Sign in again" | null {
  if (!s.needsKeys) return null;
  if (!s.signIn) return "Enter keys";
  return s.signIn.ended ? "Sign in again" : "Sign in";
}

/** Why this device can't back up there yet, when no error says so already. */
export function setUpNote(s: SetUp): string | null {
  if (!s.needsKeys) return null;
  if (!s.signIn) return "Keys stay on the device you type them on. Enter them to back up from this device too.";
  if (s.signIn.ended) return null;
  if (s.signIn.clientId) return "This device isn't signed in, so it doesn't back up there. Sign in to start again.";
  const what = s.kind === "googleDrive" ? "client ID, secret and sign-in" : "client ID and sign-in";
  return `The ${what} stay on the device you type them on. Sign in to back up from this device too.`;
}

/** What a row says before it knows of a backup there. */
export function noBackupText(s: SetUp): string {
  if (!s.needsKeys) return "Not backed up yet.";
  return s.signIn?.clientId ? "Not signed in on this device." : "Added on another device.";
}

export type When = "hourly" | "sixHourly" | "daily" | "weekly" | "sync" | "manual";

export const WHEN_OPTIONS: readonly { value: When; label: string }[] = [
  { value: "hourly", label: "Every hour" },
  { value: "sixHourly", label: "Every 6 hours" },
  { value: "daily", label: "Every day" },
  { value: "weekly", label: "Every week" },
  { value: "sync", label: "Keep in sync" },
  { value: "manual", label: "Only when I ask" },
];

export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

export const SYNC_OPTIONS: readonly { value: number; label: string }[] = [
  { value: 15, label: "Every 15 minutes" },
  { value: 60, label: "Every hour" },
  { value: 360, label: "Every 6 hours" },
];

const DEFAULT_MINUTE = 3 * 60;

export function whenOf(s: BackupSchedule): When {
  switch (s.every) {
    case "hours":
      return s.hours <= 1 ? "hourly" : "sixHourly";
    case "day":
      return "daily";
    case "week":
      return "weekly";
    case "sync":
      return "sync";
    default:
      return "manual";
  }
}

/** The schedule for a choice, keeping the time and day picked before. */
export function scheduleFor(when: When, before: BackupSchedule): BackupSchedule {
  const minute = before.every === "day" || before.every === "week" ? before.minute : DEFAULT_MINUTE;
  switch (when) {
    case "hourly":
      return { every: "hours", hours: 1 };
    case "sixHourly":
      return { every: "hours", hours: 6 };
    case "daily":
      return { every: "day", minute };
    case "weekly":
      return { every: "week", weekday: before.every === "week" ? before.weekday : 0, minute };
    case "sync":
      return { every: "sync", minutes: before.every === "sync" ? before.minutes : 60 };
    case "manual":
      return { every: "manual" };
  }
}

/** Minutes after midnight as "03:00", for a time field. */
export function timeText(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

/** "03:00" back to minutes, or null while it isn't a time. */
export function timeMinute(text: string): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(text);
  if (!m) return null;
  const minute = Number(m[1]) * 60 + Number(m[2]);
  return Number(m[2]) < 60 && minute < 24 * 60 ? minute : null;
}

/** A few words for a schedule: "Every day at 03:00". */
export function scheduleSummary(s: BackupSchedule): string {
  switch (s.every) {
    case "hours":
      return s.hours <= 1 ? "Every hour" : `Every ${s.hours} hours`;
    case "day":
      return `Every day at ${timeText(s.minute)}`;
    case "week":
      return `Every ${WEEKDAYS[s.weekday] ?? WEEKDAYS[0]} at ${timeText(s.minute)}`;
    case "sync":
      return "Kept in sync";
    default:
      return "Only when you ask";
  }
}

/** One sentence under "When to back up" about what the choice does. */
export function scheduleDetail(s: BackupSchedule): string {
  switch (s.every) {
    case "hours":
      return "While selfchat is open. One missed while your computer was off runs soon after it's back.";
    case "day":
    case "week":
      return "One missed while your computer was off or asleep runs soon after it's back.";
    case "sync":
      return "Soon after something changes, so the copy is never far behind.";
    default:
      return "Backups are made only with Back up now.";
  }
}

export const KEEP_CHOICES = [1, 3, 7, 14, 30, 90] as const;

/** The most backups a mailbox server keeps. */
export const MAILBOX_MAX_KEEP = 30;

/** The "Keep" choices: backups, or days when kept in sync. A mailbox server always keeps the last few backups. */
export function keepOptions(keep: number, s: BackupSchedule, mailbox = false): { value: number; label: string }[] {
  const unit = s.every === "sync" && !mailbox ? "day" : "backup";
  const choices = mailbox ? KEEP_CHOICES.filter((n) => n <= MAILBOX_MAX_KEEP) : KEEP_CHOICES;
  const values = [...new Set<number>([...choices, keep])].sort((a, b) => a - b);
  return values.map((n) => ({ value: n, label: `${n} ${unit}${n === 1 ? "" : "s"}` }));
}
