// Sets the app's version everywhere it's written down:
// tauri.conf.json, the package.json files, Cargo.toml, Cargo.lock and the
// iPad project (src-tauri/gen/apple).
//
//   node scripts/set-version.mjs 0.2.0
//
// Cargo.lock is edited directly (only this workspace's own crates), so it
// works without fetching dependencies. Used by the release workflow and by
// `pnpm release`.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const CRATES = ["selfchat-app", "selfchat-core"];

export function setVersion(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error(`Not a version: ${version}`);
  const json = (path, fn) => {
    const data = JSON.parse(readFileSync(path, "utf8"));
    fn(data);
    writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
  };
  json("src-tauri/tauri.conf.json", (c) => (c.version = version));
  for (const p of ["package.json", "src/package.json", "packages/ui/package.json"]) {
    json(p, (c) => (c.version = version));
  }
  const edit = (path, fn) => writeFileSync(path, fn(readFileSync(path, "utf8")));
  edit("Cargo.toml", (s) => s.replace(/(\[workspace\.package\][^[]*?version = ")[^"]+(")/, `$1${version}$2`));
  edit("Cargo.lock", (s) => {
    for (const name of CRATES) {
      s = s.replace(new RegExp(`(\\[\\[package\\]\\]\\r?\\nname = "${name}"\\r?\\nversion = ")[^"]+(")`), `$1${version}$2`);
    }
    return s;
  });
  // The iPad project: its spec and the Info.plist made from it.
  const yml = "src-tauri/gen/apple/project.yml";
  if (existsSync(yml)) {
    edit(yml, (s) =>
      s
        .replace(/(CFBundleShortVersionString: )\S+/, `$1${version}`)
        .replace(/(CFBundleVersion: ")[^"]+(")/, `$1${version}$2`),
    );
  }
  const plist = "src-tauri/gen/apple/selfchat-app_iOS/Info.plist";
  if (existsSync(plist)) {
    edit(plist, (s) =>
      s.replace(/(<key>CFBundle(?:ShortVersionString|Version)<\/key>\s*<string>)[^<]+(<\/string>)/g, `$1${version}$2`),
    );
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) setVersion(process.argv[2]);
