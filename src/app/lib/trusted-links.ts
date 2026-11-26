/**
 * Trusted websites: links to them open straight away, links anywhere else
 * ask first and show where they really go. Kept on this device only.
 */
const KEY = "selfchat.trustedSites";

/** The website a link goes to, without "www.", or null if it isn't a web link. */
export function siteOf(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.hostname.toLowerCase().replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

/** Whether a link goes to one of `sites` (the exact website, not others under it). */
export function isTrustedIn(url: string, sites: readonly string[]): boolean {
  const site = siteOf(url);
  return !!site && sites.includes(site);
}

export function trustedSites(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

function save(sites: string[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(sites));
  } catch {
    // Not remembered; it asks again next time.
  }
}

export function isTrusted(url: string): boolean {
  return isTrustedIn(url, trustedSites());
}

export function trustSite(site: string) {
  const sites = trustedSites();
  if (!sites.includes(site)) save([...sites, site].sort());
}

export function forgetTrustedSites() {
  save([]);
}
