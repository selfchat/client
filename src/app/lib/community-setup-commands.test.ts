/**
 * The community server setup commands only ever use the public
 * selfchat/community image, and the owner link command finds the
 * container both ways start. Run with `pnpm test:ui` (node --test).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { COMMUNITY_SETUP_WAYS, CONTAINER, OWNER_LINK_COMMAND, communitySetupCommand } from "./community-setup-commands.ts";

const everything = [...COMMUNITY_SETUP_WAYS.map(communitySetupCommand), OWNER_LINK_COMMAND];

test("every image is the public selfchat/community image, latest", () => {
  for (const text of everything) {
    for (const image of text.match(/ghcr\.io\/\S+/g) ?? []) {
      assert.equal(image, "ghcr.io/selfchat/community:latest");
    }
  }
  for (const way of COMMUNITY_SETUP_WAYS) assert.match(communitySetupCommand(way), /ghcr\.io\/selfchat\/community:latest/);
});

test("no links anywhere else", () => {
  for (const text of everything) assert.equal(text.match(/https?:\/\//g), null, text);
});

test("the owner link command finds the container both ways start", () => {
  assert.ok(OWNER_LINK_COMMAND.includes(` ${CONTAINER} `));
  for (const way of COMMUNITY_SETUP_WAYS) assert.ok(communitySetupCommand(way).includes(CONTAINER), way);
});

test("the server keeps its key in a volume both ways", () => {
  for (const way of COMMUNITY_SETUP_WAYS) assert.match(communitySetupCommand(way), /selfchat-community-data:\/var\/lib\/selfchat-community/);
});
