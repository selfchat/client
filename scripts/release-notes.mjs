#!/usr/bin/env node
// Writes a release's notes: everything in the tags since the last
// published release, the newest first. Merging only tags a version, so one
// release can bring many tags at once.
//
//   node scripts/release-notes.mjs v0.30.0            # prints them
//   node scripts/release-notes.mjs v0.30.0 --tags     # only the tags it covers
//
// Needs the repository's tags (git fetch --tags) and gh, signed in.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const VERSION = /^v(\d+)\.(\d+)\.(\d+)$/;

/** Compares two tags by version: negative when `a` is older. */
export function compareTags(a, b) {
  const [x, y] = [a, b].map((t) => VERSION.exec(t).slice(1).map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** The tags a release of `tag` covers, newest first: those after the last published release before it. */
export function tagsIn(tag, tags, published) {
  const before = published.filter((t) => VERSION.test(t) && compareTags(t, tag) < 0).sort(compareTags).at(-1);
  return tags
    .filter((t) => VERSION.test(t) && compareTags(t, tag) <= 0 && (!before || compareTags(t, before) > 0))
    .sort((a, b) => compareTags(b, a));
}

/** One set of notes from several tags' messages, under the release's own heading. */
export function joinNotes(tag, messages) {
  const bodies = messages.map((m) =>
    m
      .replace(/\r/g, "")
      .replace(/^## selfchat v.*$/m, "")
      .trim(),
  );
  const kept = bodies.filter((b, i) => b && bodies.indexOf(b) === i);
  return `## selfchat ${tag}\n\n${kept.join("\n")}\n`;
}

const out = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8" }).trim();

/** The tags already published as releases (not drafts). */
export function publishedTags() {
  const list = out("gh", ["release", "list", "-R", "selfchat/client", "--exclude-drafts", "--limit", "1000", "--json", "tagName", "--jq", ".[].tagName"]);
  return list.split(/\s+/).filter(Boolean);
}

/** Every version tag in this clone. */
export function versionTags() {
  return out("git", ["tag", "-l", "v*"]).split(/\s+/).filter((t) => VERSION.test(t));
}

/** The notes for releasing `tag` now. */
export function notesFor(tag) {
  const tags = tagsIn(tag, versionTags(), publishedTags());
  return { tags, notes: joinNotes(tag, tags.map((t) => out("git", ["tag", "-l", "--format=%(contents)", t]))) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const tag = process.argv[2];
  if (!VERSION.test(tag ?? "")) {
    console.error("Usage: node scripts/release-notes.mjs v<version>");
    process.exit(1);
  }
  const { tags, notes } = notesFor(tag);
  console.log(process.argv.includes("--tags") ? tags.join("\n") : notes);
}
