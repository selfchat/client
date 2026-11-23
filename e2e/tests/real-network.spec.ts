/**
 * Nightly: friend codes and linking a device over the real DHT, which can
 * take a while and depends on the internet. Runs only with
 * SELFCHAT_E2E_REAL_NETWORK=1.
 */
import { expect, test } from "@playwright/test";
import { createAccount, devices, message, send, stopAll } from "./devices";

test.skip(!process.env.SELFCHAT_E2E_REAL_NETWORK, "Set SELFCHAT_E2E_REAL_NETWORK=1 to run against the real DHT");
test.afterEach(async ({}, info) => stopAll(info));

test("adding a friend with a friend code", async ({}, info) => {
  const [alice, bob] = await devices(info, "Alice", "Bob");
  await createAccount(alice);
  await createAccount(bob);

  // Bob reads out his code.
  await bob.page.getByRole("button", { name: /^Friends/ }).first().click();
  await bob.page.getByRole("button", { name: "Add friend" }).first().click();
  const shown = bob.page.getByText(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
  await expect(shown).toBeVisible({ timeout: 3 * 60 * 1000 });
  const code = await shown.innerText();

  await alice.page.getByRole("button", { name: /^Friends/ }).first().click();
  await alice.page.getByRole("button", { name: "Add friend" }).first().click();
  await alice.page.getByPlaceholder("7KQ2-M9XD, or paste a link").fill(code);
  await alice.page.getByRole("button", { name: "Find" }).click();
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
  await alice.page.getByPlaceholder("7KQ2-M9XD, or paste a link").fill(link);
  await alice.page.getByRole("button", { name: "Add", exact: true }).click();
  await send(alice, "Before the laptop");

  // The laptop shows a code; Alice's first device types it in.
  await laptop.page.getByRole("button", { name: /Sign in with your phone or computer/ }).click();
  const shown = laptop.page.getByText(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  await expect(shown).toBeVisible({ timeout: 3 * 60 * 1000 });
  const code = await shown.innerText();
  // Settings, through the switcher.
  await alice.page.keyboard.press("Control+K");
  await alice.page.getByPlaceholder("Jump to a chat, setting or message").fill("Settings");
  await alice.page.keyboard.press("Enter");
  await alice.page.getByRole("button", { name: "Add a device" }).click();
  await alice.page.getByPlaceholder("7KQ2-M9XD").fill(code);
  await alice.page.getByRole("button", { name: "Add", exact: true }).click();

  await expect(laptop.page.getByRole("heading", { name: "Direct messages", exact: true })).toBeVisible({ timeout: 3 * 60 * 1000 });
  await laptop.page.getByRole("button").filter({ hasText: "Bob" }).first().click();
  await expect(message(laptop, "Before the laptop")).toBeVisible();
});
