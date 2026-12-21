/**
 * Posts on X, told by their link alone, so a preview needs nothing more
 * sent with it. No imports, so `pnpm test:ui` can check it.
 */

/** When X started writing the time into a post's number (November 2010). */
const NUMBERS_START = 1288834974657n;
/** Posts before that were just counted. */
const FIRST_TIMED = 30_000_000_000n;

/** The post a link goes to and when it was posted (null for the oldest), or null if it isn't a post on X. */
export function xPost(link: string): { id: string; postedAt: number | null } | null {
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    return null;
  }
  if (!/^(?:(?:www|mobile|m)\.)?(?:x|twitter)\.com$/.test(u.hostname)) return null;
  const id = /^\/(?:i\/web\/status|[^/]+\/status(?:es)?)\/(\d{1,20})(?:\/|$)/.exec(u.pathname)?.[1];
  if (!id) return null;
  const n = BigInt(id);
  return { id, postedAt: n < FIRST_TIMED ? null : Number((n >> 22n) + NUMBERS_START) };
}
