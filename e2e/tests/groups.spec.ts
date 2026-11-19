import { expect, test } from "@playwright/test";
import { addFriend, createAccount, devices, message, openChat, send, stopAll } from "./devices";

test.afterEach(async ({}, info) => stopAll(info));

test("a group of three, with permissions", async ({}, info) => {
  const [alice, bob, carol] = await devices(info, "Alice", "Bob", "Carol");
  for (const d of [alice, bob, carol]) await createAccount(d);
  // Alice knows both; Bob and Carol only meet in the group.
  await addFriend(alice, bob);
  await addFriend(bob, alice);
  await addFriend(alice, carol);
  await addFriend(carol, alice);

  // Alice starts a group with both.
  await alice.page.getByRole("button", { name: "Start something new" }).click();
  await alice.page.getByRole("menuitem", { name: /New group/ }).click();
  await alice.page.getByPlaceholder("e.g. Braai club").fill("Trip");
  await alice.page.getByRole("dialog").getByRole("button").filter({ hasText: "Bob" }).click();
  await alice.page.getByRole("dialog").getByRole("button").filter({ hasText: "Carol" }).click();
  await alice.page.getByRole("button", { name: "Create group" }).click();
  await expect(alice.page.getByPlaceholder("Message Trip")).toBeVisible();

  await send(alice, "Welcome to the trip");
  for (const d of [bob, carol]) {
    await expect(d.page.getByRole("button").filter({ hasText: "Trip" }).first()).toBeVisible();
    await openChat(d, "Trip");
    await expect(message(d, "Welcome to the trip")).toBeVisible();
  }
  await send(carol, "Count me in");
  await expect(message(bob, "Count me in")).toBeVisible();
  await expect(message(alice, "Count me in")).toBeVisible();

  // Only the owner may rename the group, until she lets Bob.
  await expect(bob.page.getByRole("button", { name: "Rename group" })).toHaveCount(0);
  await alice.page.getByRole("button", { name: "What Bob may do" }).click();
  await alice.page.getByRole("switch", { name: "Rename the group and pin messages" }).click();
  await expect(bob.page.getByRole("button", { name: "Rename group" })).toBeVisible();
  await expect(carol.page.getByRole("button", { name: "Rename group" })).toHaveCount(0);
});
