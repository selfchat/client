import { expect, test } from "@playwright/test";
import { befriend, createAccount, devices, message, send, sendFile, stopAll } from "./devices";

test.afterEach(async ({}, info) => stopAll(info));

test("two friends message each other: replies, files, reactions and deleting", async ({}, info) => {
  const [alice, bob] = await devices(info, "Alice", "Bob");
  await createAccount(alice);
  await createAccount(bob);
  await befriend(alice, bob);

  // Messages both ways. Bob ends up in his chat with Alice after adding her.
  await send(alice, "Hello Bob");
  await expect(message(bob, "Hello Bob")).toBeVisible();
  await send(bob, "Hi Alice");
  await expect(message(alice, "Hi Alice")).toBeVisible();

  // A file.
  await sendFile(alice, "notes.txt", "Things to bring: tent, torch.");
  await expect(bob.page.getByText("notes.txt").first()).toBeVisible();

  // A reaction.
  await message(bob, "Hello Bob").hover();
  await bob.page.getByRole("button", { name: "React 👍" }).first().click();
  await expect(message(alice, "Hello Bob").getByText("👍")).toBeVisible();

  // Deleting for everyone.
  await message(alice, "Hello Bob").hover();
  await alice.page.getByRole("button", { name: "More", exact: true }).last().click();
  await alice.page.getByRole("menuitem", { name: "Delete for everyone" }).click();
  await expect(bob.page.getByText("This message was deleted")).toBeVisible();
  await expect(message(bob, "Hello Bob")).toHaveCount(0);
});

test("blocking stops messages", async ({}, info) => {
  const [alice, bob] = await devices(info, "Alice", "Bob");
  await createAccount(alice);
  await createAccount(bob);
  await befriend(alice, bob);
  await send(alice, "Before the block");
  await expect(message(bob, "Before the block")).toBeVisible();

  // Bob blocks Alice from the chat list.
  const chats = bob.page.getByRole("region", { name: /direct messages/i });
  await chats.getByRole("button").filter({ hasText: "Alice" }).click({ button: "right" });
  await bob.page.getByRole("menuitem", { name: "Block" }).click();
  await expect(bob.page.getByText("You blocked Alice")).toBeVisible();

  await send(alice, "After the block");
  // Give it time to arrive if it were going to.
  await bob.page.waitForTimeout(15_000);
  await expect(message(bob, "After the block")).toHaveCount(0);
});

test("friends see the game you're playing, until you hide it", async ({}, info) => {
  const [alice, bob] = await devices(info, "Alice", "Bob");
  await createAccount(alice);
  await createAccount(bob);
  await befriend(alice, bob);
  await send(alice, "Hello Bob");
  await expect(message(bob, "Hello Bob")).toBeVisible();

  // As if a game was found running on Alice's computer.
  const play = (title: string | null, hideFromFriends = false) =>
    alice.page.evaluate(
      ([title, hideFromFriends]) =>
        (window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__.invoke("set_game", {
          game: title && { title, details: "", join: "", started: Math.floor(Date.now() / 1000) - 600 },
          hideFromFriends,
          hiddenIn: [],
        }),
      [title, hideFromFriends] as const,
    );
  const seen = bob.page.getByText("Playing Chess");
  await play("Chess");
  // In Bob's chat list and at the top of the chat.
  await expect(seen).toHaveCount(2);
  await play("Chess", true);
  await expect(seen).toHaveCount(0);
  await play("Chess");
  await expect(seen).toHaveCount(2);
  await play(null);
  await expect(seen).toHaveCount(0);
});
