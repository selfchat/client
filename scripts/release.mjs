#!/usr/bin/env node
// Ships a new version by hand: `pnpm release 0.2.0`
//
// Normally you don't need this: merging a pull request releases it (see
// .github/workflows/release-on-merge.yml). This is for a release without
// a pull request.
//
// 1. Sets the version in tauri.conf.json, Cargo.toml and package.json files.
// 2. Commits, tags vX.Y.Z and pushes (run it on an up-to-date main).
// 3. Starts the build in selfchat/client-releases, which signs the installers,
//    publishes them and updates the feed installed apps check.
import { execFileSync } from "node:child_process";
import { setVersion } from "./set-version.mjs";

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
  console.error("Usage: pnpm release <version>, for example: pnpm release 0.2.0");
  process.exit(1);
}
const tag = `v${version}`;
const run = (cmd, args) => execFileSync(cmd, args, { stdio: "inherit" });
const out = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8" }).trim();

if (out("git", ["status", "--porcelain"])) {
  console.error("Commit or stash your changes first.");
  process.exit(1);
}
if (out("git", ["rev-parse", "--abbrev-ref", "HEAD"]) !== "main") {
  console.error("Release from main.");
  process.exit(1);
}

setVersion(version);

// Nothing to commit when the version was already set (e.g. the first release).
if (out("git", ["status", "--porcelain"])) run("git", ["commit", "-am", `Release ${tag}`]);
run("git", ["tag", "-a", tag, "-m", `selfchat ${tag}`]);
run("git", ["push", "origin", "main", tag]);
run("gh", ["workflow", "run", "release.yml", "-R", "selfchat/client-releases", "-f", `tag=${tag}`]);
console.log(`\nBuilding ${tag}. Follow it with: gh run watch -R selfchat/client-releases`);
console.log("Installed apps offer the update once the release is published.");
