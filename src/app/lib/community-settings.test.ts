import assert from "node:assert/strict";
import test from "node:test";
import { communitySettingsHash, readCommunitySettings, isCommunityEditor } from "./community-settings.ts";

test("community settings open on Overview without an editor", () => {
  assert.deepEqual(readCommunitySettings(communitySettingsHash("club")), { id: "club", page: "overview", target: null });
  assert.equal(isCommunityEditor("overview"), false);
});

test("a channel settings link keeps the community and channel separate", () => {
  const hash = communitySettingsHash("club/one", "channelSettings", "channel/#1");
  assert.deepEqual(readCommunitySettings(hash), { id: "club/one", page: "channelSettings", target: "channel/#1" });
  assert.equal(isCommunityEditor("channelSettings"), true);
});

test("a malformed link cannot open an editor", () => {
  assert.equal(readCommunitySettings("community/club/role/%").id, "");
});
