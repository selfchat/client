#!/usr/bin/env node
// Publishes a release. Merging pull requests only tags versions (see
// .github/workflows/release-on-merge.yml); nobody gets them until this runs.
//
//   pnpm release            # publishes the newest tag, with the notes of
//                           # every tag since the last published release
//   pnpm release --dry-run  # shows what that would publish, and stops
//   pnpm release 0.30.0     # tags main as 0.30.0 first, for a version
//                           # without a pull request, then publishes it
//
// The build (build.yml) signs the installers, publishes them and updates
// the feed installed apps check.
import { execFileSync } from "node:child_process";
import { compareTags, notesFor, publishedTags, versionTags } from "./release-notes.mjs";
import { setVersion } from "./set-version.mjs";

const args = process.argv.slice(2);
const dry = args.includes("--dry-run");
const version = args.find((a) => a !== "--dry-run");
const run = (cmd, args) => execFileSync(cmd, args, { stdio: "inherit" });
const out = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8" }).trim();
const stop = (why) => {
  console.error(why);
  process.exit(1);
};

if (version && (dry || !/^\d+\.\d+\.\d+$/.test(version))) stop("Usage: pnpm release [--dry-run], or pnpm release <version>, for example: pnpm release 0.30.0");

if (version) {
  const tag = `v${version}`;
  if (out("git", ["status", "--porcelain"])) stop("Commit or stash your changes first.");
  if (out("git", ["rev-parse", "--abbrev-ref", "HEAD"]) !== "main") stop("Release from main.");
  setVersion(version);
  // Nothing to commit when the version was already set (e.g. the first release).
  if (out("git", ["status", "--porcelain"])) run("git", ["commit", "-am", `Release ${tag}`]);
  run("git", ["tag", "-a", tag, "-m", `selfchat ${tag}`]);
  run("git", ["push", "origin", "main", tag]);
}

run("git", ["fetch", "--quiet", "--tags", "origin"]);
const tag = version ? `v${version}` : versionTags().sort(compareTags).at(-1);
if (!tag) stop("There are no version tags yet.");
if (publishedTags().includes(tag)) stop(`${tag} is published already: nothing new is tagged since.`);

const { tags, notes } = notesFor(tag);
console.log(`${tag} brings ${tags.length === 1 ? "1 tag" : `${tags.length} tags`}: ${tags.join(", ")}\n\n${notes}`);
if (dry) process.exit(0);

run("gh", ["workflow", "run", "build.yml", "-R", "selfchat/client", "--ref", "main", "-f", `tag=${tag}`]);
console.log(`Building ${tag}. Follow it with: gh run watch -R selfchat/client`);
console.log("Installed apps offer the update once the release is published.");
