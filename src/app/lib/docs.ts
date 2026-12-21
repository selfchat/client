/**
 * Links from the app to the guides (selfchat/website, under /docs).
 *
 * The address comes from `VITE_SELFCHAT_DOCS_URL` at build time, like
 * `https://example.com/docs`. Without it, release builds show no links, and
 * the browser preview links to the website's own dev server (`pnpm dev` in
 * selfchat/website), so links can be checked before the guides are online.
 */
const configured = (import.meta.env.VITE_SELFCHAT_DOCS_URL as string | undefined)?.trim();
const base = (configured || (import.meta.env.DEV ? "http://localhost:3000/docs" : "")).replace(/\/+$/, "");

/** The full address of a guide, like `privacy-and-safety/app-lock#forgot-your-pin`, or null without one. */
export function docsUrl(path: string): string | null {
  return base ? `${base}/${path.replace(/^\/+/, "")}` : null;
}

/** The website a password manager keeps your recovery words under: where the guides are. */
export const DOCS_SITE = base ? new URL(base).host : "selfchat";

/** The guide for each Settings page, by its id. Pages without one have none. */
export const SETTINGS_DOCS: Record<string, string> = {
  profile: "profile-and-status",
  recovery: "privacy-and-safety/recovery-words",
  devices: "devices",
  privacy: "privacy-and-safety/privacy-settings",
  lock: "privacy-and-safety/app-lock",
  blocked: "privacy-and-safety/blocking-and-ignoring",
  sounds: "sounds-and-notifications",
  voice: "calls#voice-and-video-settings",
  media: "files",
  node: "mailboxes",
  backups: "mailboxes/backups",
  connection: "troubleshooting",
};
