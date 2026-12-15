/**
 * Nightly: friend codes and linking a device over the real DHT, which can
 * take a while and depends on the internet. Runs only with
 * SELFCHAT_E2E_REAL_NETWORK=1.
 */
import { expect, test } from "@playwright/test";
import { createAccount, devices, message, pasteFriendLink, readCode, send, stopAll, typeCode } from "./devices";

test.skip(!process.env.SELFCHAT_E2E_REAL_NETWORK, "Set SELFCHAT_E2E_REAL_NETWORK=1 to run against the real DHT");
test.afterEach(async ({}, info) => stopAll(info));

test("adding a friend with a friend code", async ({}, info) => {
  const [alice, bob] = await devices(info, "Alice", "Bob");
  await createAccount(alice);
  await createAccount(bob);

  // Bob reads out his code.
  await bob.page.getByRole("button", { name: /^Friends/ }).first().click();
  await bob.page.getByRole("button", { name: "Add friend" }).first().click();
  const code = await readCode(bob.page);

  await alice.page.getByRole("button", { name: /^Friends/ }).first().click();
  await alice.page.getByRole("button", { name: "Add friend" }).first().click();
  // A full code looks itself up.
  await typeCode(alice.page, "Their code", code);
  await alice.page.getByRole("button", { name: /Add Bob/ }).click({ timeout: 3 * 60 * 1000 });
  await expect(alice.page.getByPlaceholder("Message Bob")).toBeVisible();

  await send(alice, "Found you by code");
  await bob.page.keyboard.press("Escape");
  await bob.page.getByRole("button").filter({ hasText: "Friends" }).first().click();
  await expect(bob.page.getByText("Alice").first()).toBeVisible({ timeout: 3 * 60 * 1000 });
});

test("linking a second device brings the chats", async ({}, info) => {
  const [alice, laptop, bob] = await devices(info, "Alice", "Laptop", "Bob");
  await createAccount(alice);
  await createAccount(bob);
  // Alice and Bob talk first, so there's history to bring.
  const link = await bob.page.evaluate(async () => {
    const t = (window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string) => Promise<{ full: string }> } }).__TAURI_INTERNALS__;
    return (await t.invoke("friend_link")).full;
  });
  await alice.page.getByRole("button", { name: /^Friends/ }).first().click();
  await alice.page.getByRole("button", { name: "Add friend" }).first().click();
  await pasteFriendLink(alice.page, link);
  await alice.page.getByRole("button", { name: "Add", exact: true }).click();
  await send(alice, "Before the laptop");

  // The laptop shows a code; Alice's first device types it in.
  await laptop.page.getByRole("button", { name: /Sign in with your phone or computer/ }).click();
  const code = await readCode(laptop.page);
  // Settings, through the switcher.
  await alice.page.keyboard.press("Control+K");
  await alice.page.getByPlaceholder("Jump to a chat, setting or message").fill("Settings");
  await alice.page.keyboard.press("Enter");
  await alice.page.getByRole("link", { name: "Your devices" }).click();
  await expect(alice.page.getByRole("heading", { name: "Your devices" })).toBeVisible();
  // The page's own button, not the one in the reminder at the top, which only leads here.
  await alice.page.getByRole("button", { name: "Add a device" }).last().click();
  await typeCode(alice.page, "Code from the new device", code);
  await alice.page.getByRole("button", { name: "Add", exact: true }).click();

  // The laptop opens by itself, with Alice's chats.
  const bobsChat = laptop.page.getByRole("button").filter({ hasText: "Bob" }).first();
  await expect(bobsChat).toBeVisible({ timeout: 3 * 60 * 1000 });
  await bobsChat.click();
  await expect(message(laptop, "Before the laptop")).toBeVisible();
});
