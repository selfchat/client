/**
 * The mailbox server setup commands and links only ever point at
 * selfchat/mailbox-server-releases (its latest release) and the public Docker
 * image, never the app's releases or a fixed server version, so they can't
 * go stale. Run with `pnpm test:ui` (node --test).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { SETUP_LINKS, SETUP_WAYS, setupCommand } from "./mailbox-setup-commands.ts";

const TOKEN = "eyJ2IjoxfQ";
const IMAGE = "ghcr.io/selfchat/server:";
const RELEASES = "https://github.com/selfchat/mailbox-server-releases/";

const everything = [...SETUP_WAYS.map((w) => setupCommand(w, TOKEN)), ...SETUP_LINKS];

test("every link is in selfchat/mailbox-server-releases", () => {
  for (const text of everything) {
    for (const url of text.match(/https?:\/\/\S+/g) ?? []) {
      assert.ok(url.startsWith(RELEASES), `${url} isn't in selfchat/mailbox-server-releases`);
    }
  }
});

test("every image is the public selfchat/mailbox-server image", () => {
  for (const text of everything) {
    for (const image of text.match(/ghcr\.io\/\S+/g) ?? []) {
      assert.ok(image.startsWith(IMAGE), `${image} isn't ${IMAGE}…`);
    }
  }
});

test("nothing names the app's releases or a fixed server version", () => {
  for (const text of everything) {
    assert.ok(!/selfchat\/(releases|client-releases)\b/.test(text), `names the app's releases: ${text}`);
    assert.ok(!/server-v\d/.test(text), `names a fixed server version: ${text}`);
    assert.ok(!/releases\/download\//.test(text), `downloads from a fixed release: ${text}`);
  }
});

test("each command carries the setup token", () => {
  for (const way of SETUP_WAYS) {
    assert.ok(setupCommand(way, TOKEN).includes(`SELFCHAT_SETUP`), way);
    assert.ok(setupCommand(way, TOKEN).includes(TOKEN), way);
  }
});

test("Docker uses the standard container and volume names", () => {
  for (const way of ["docker", "compose"] as const) {
    const c = setupCommand(way, TOKEN);
    for (const name of ["selfchat-mailbox", "selfchat-data", "selfchat-key", "selfchat-backups"]) {
      assert.ok(c.includes(name), `${way} lacks ${name}`);
    }
  }
});
