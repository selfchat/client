/**
 * The words and choices for backup storage: what each provider's endpoint
 * looks like, and the "When to back up" choices. No UI here, so it's tested
 * with node (`pnpm test:ui`).
 */
import type { BackupSchedule, S3Location, S3Provider } from "../core/bindings";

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

/** The "Keep" choices: backups, or days when kept in sync. */
export function keepOptions(keep: number, s: BackupSchedule): { value: number; label: string }[] {
  const unit = s.every === "sync" ? "day" : "backup";
  const values = [...new Set<number>([...KEEP_CHOICES, keep])].sort((a, b) => a - b);
  return values.map((n) => ({ value: n, label: `${n} ${unit}${n === 1 ? "" : "s"}` }));
}
