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
  await alice.page.getByRole("button", { name: "New group" }).first().click();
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

  // Both have read Alice's message: right-click it, Message info.
  await message(alice, "Welcome to the trip").click({ button: "right" });
  await alice.page.getByRole("menuitem", { name: "Message info" }).click();
  const panel = alice.page.getByRole("dialog");
  await expect(panel.getByText("Read by")).toBeVisible();
  await expect(panel.getByRole("listitem").filter({ hasText: "Bob" })).toBeVisible();
  await expect(panel.getByRole("listitem").filter({ hasText: "Carol" })).toBeVisible();
  await alice.page.keyboard.press("Escape");
  // Not on other people's messages.
  await message(alice, "Count me in").click({ button: "right" });
  await expect(alice.page.getByRole("menuitem", { name: "Message info" })).toHaveCount(0);
  await alice.page.keyboard.press("Escape");

  // Details start closed. Open them to see who may rename the group.
  for (const d of [alice, bob, carol]) {
    await d.page.getByRole("button", { name: "Show details" }).click();
  }

  // Only the owner may rename the group, until she lets Bob.
  // The permissions button shows when its row is under the pointer.
  await expect(bob.page.getByRole("button", { name: "Rename group" })).toHaveCount(0);
  // Bob's row in the member list (messages are rows with his name too).
  await alice.page.locator("div.group", { has: alice.page.getByRole("button", { name: "What Bob may do" }) }).hover();
  await alice.page.getByRole("button", { name: "What Bob may do" }).click();
  await alice.page.getByRole("switch", { name: "Rename the group and pin messages" }).click();
  await expect(bob.page.getByRole("button", { name: "Rename group" })).toBeVisible();
  await expect(carol.page.getByRole("button", { name: "Rename group" })).toHaveCount(0);
});
