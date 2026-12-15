import { expect, test, type Locator, type Page } from "@playwright/test";
import { befriend, createAccount, devices, message, send, stopAll } from "./devices";

test.afterEach(async ({}, info) => stopAll(info));

/** All of `what` is in the window, once it has stopped moving. */
async function inWindow(page: Page, what: Locator) {
  await expect(what).toBeVisible();
  await expect
    .poll(() =>
      what.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1;
      }),
    )
    .toBe(true);
}

test("the largest text keeps menus and panels in the window", async ({}, info) => {
  const [alice, bob] = await devices(info, "Alice", "Bob");
  await createAccount(alice);
  await createAccount(bob);
  await befriend(alice, bob);
  await send(alice, "Hello Bob");
  const { page } = alice;
  const width = await page.evaluate(() => innerWidth);

  await page.getByRole("button", { name: "Settings", exact: true }).first().click();
  await page.getByRole("navigation", { name: "Settings" }).getByText("Appearance", { exact: true }).click();
  await page.getByRole("combobox", { name: "Text size" }).or(page.getByRole("button", { name: /Text size/ })).first().click();
  await page.getByRole("option", { name: "Largest" }).click();
  // The window scales the page, so there's less of it to lay out in.
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(width * 0.8);
  await page.getByRole("button", { name: "Close settings" }).click();

  // The emoji panel, at the right edge.
  await page.getByRole("button", { name: "Emoji", exact: true }).click();
  await inWindow(page, page.getByRole("dialog", { name: "Emoji" }));
  await page.screenshot({ path: info.outputPath("emoji.png") });
  await page.keyboard.press("Escape");
  await expect(page.getByPlaceholder("Message Bob")).toBeVisible();

  // A message's menu, where you right-click.
  const at = (await message(alice, "Hello Bob").boundingBox())!;
  await message(alice, "Hello Bob").click({ button: "right" });
  const menu = page.getByRole("menu").first();
  await inWindow(page, menu);
  await page.screenshot({ path: info.outputPath("menu.png") });
  const box = (await menu.boundingBox())!;
  expect(box.x).toBeLessThanOrEqual(at.x + at.width + 2);
  await page.keyboard.press("Escape");

  // Still the same after opening selfchat again.
  await page.reload();
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(width * 0.8);
});
