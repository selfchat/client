/**
 * Calls between two friends, in the chat: ringing, answering, the call
 * over the messages, one way to end the call wherever you are, and sharing.
 *
 * Runs only with SELFCHAT_E2E_CALLS=1: a call needs a microphone and
 * speakers, which the machines that run the tests don't have.
 */
import { expect, test } from "@playwright/test";
import { befriend, createAccount, devices, openChat, send, stopAll, message, type Device } from "./devices";

test.skip(!process.env.SELFCHAT_E2E_CALLS, "needs SELFCHAT_E2E_CALLS=1 and sound devices");
test.afterEach(async ({}, info) => stopAll(info));

test("two friends call: ring, answer, talk in the chat, share and end the call", async ({}, info) => {
  const shot = (d: Device, name: string) => d.page.screenshot({ path: info.outputPath(`${d.name}-${name}.png`) });
  const [alice, bob] = (await devices(info, "Alice", "Bob")) as [Device, Device];
  await createAccount(alice);
  await createAccount(bob);
  await befriend(alice, bob);
  await openChat(alice, "Bob");
  await send(alice, "Can I call you?");
  await expect(message(bob, "Can I call you?")).toBeVisible();

  const calling = alice.page.getByRole("button", { name: "Voice call" });
  await expect(calling).toBeEnabled();
  await calling.click();
  await expect(alice.page.getByRole("button", { name: "Cancel call" })).toHaveCount(1);
  await expect(bob.page.getByText("Calling you")).toBeVisible({ timeout: 30_000 });
  await shot(alice, "1-ringing");
  await shot(bob, "1-rung");
  await bob.page.getByRole("button", { name: "Answer" }).click();

  // Both see the call over their messages, each with one way out.
  for (const d of [alice, bob]) {
    await expect(d.page.getByText("In a call")).toBeVisible({ timeout: 30_000 });
    await expect(d.page.getByRole("list", { name: /^In the call with/ }).getByRole("listitem")).toHaveCount(2);
    await expect(d.page.getByRole("button", { name: "End call" })).toHaveCount(1);
  }
  await shot(alice, "2-in-call");

  // Elsewhere in the app, the corner keeps the call and the way out.
  await alice.page.getByRole("button", { name: "Settings" }).first().click();
  await expect(alice.page.getByRole("button", { name: "End call" })).toHaveCount(1);
  await shot(alice, "3-settings");
  await alice.page.getByRole("button", { name: "Go to Bob" }).click();

  // The camera is behind Share screen, with the other devices.
  await alice.page.getByRole("button", { name: "Screen sharing options" }).first().click();
  await alice.page.getByRole("menuitem", { name: "Share your camera…" }).click();
  await expect(alice.page.getByRole("tab", { name: "Devices" })).toHaveAttribute("aria-selected", "true");
  await shot(alice, "4-devices");

  // Sharing a screen shows large for Bob; one lit button each place stops it.
  await alice.page.getByRole("tab", { name: "Entire screen" }).click();
  await alice.page.getByRole("button", { name: /^Share (Screen 1|Your screen)$/ }).click();
  await expect(bob.page.getByRole("button", { name: "Show everyone" })).toBeVisible({ timeout: 30_000 });
  await bob.page.waitForTimeout(1500);
  await shot(bob, "5-watching");
  await alice.page.getByRole("button", { name: "Stop sharing" }).first().click();
  await expect(bob.page.getByRole("button", { name: "Show everyone" })).toHaveCount(0);

  await alice.page.getByRole("button", { name: "End call" }).click();
  for (const d of [alice, bob]) await expect(d.page.getByRole("list", { name: /^In the call with/ })).toHaveCount(0);
  await expect(calling).toBeEnabled();
});
