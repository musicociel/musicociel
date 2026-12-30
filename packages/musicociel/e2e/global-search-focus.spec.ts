import { expectAppUrl, gotoApp } from "./helpers.js";
import { expect, test } from "./fixtures.js";

test("global search keeps input focus when scrolling is caused by viewport resize", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Search" });
  const input = dialog.getByRole("searchbox");
  await expect(input).toBeFocused();
  await expect(dialog.locator("li a").first()).toBeVisible();

  await dialog.locator("div.overflow-y-auto").evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    element.dispatchEvent(new Event("scroll"));
  });

  await expect(input).toBeFocused();
});

test("song back returns to the page where global search was opened", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Search" });
  await dialog.getByRole("searchbox").fill("amazing grace");
  await dialog
    .getByRole("link", { name: /Amazing Grace/u })
    .first()
    .click();
  await expectAppUrl(page, /\/lib\/e2e\/song\/amazing-grace\.cho$/u);

  await page.getByRole("button", { name: "Back", exact: true }).click();

  await expectAppUrl(page, "/");
  await expect(page.getByRole("region", { name: "Libraries" })).toBeVisible();
});

test("global search traps keyboard focus and restores its trigger", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);
  const trigger = page.getByRole("button", { name: "Search", exact: true });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Search" });
  await expect(dialog.locator("li a").first()).toBeVisible();
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  const lastResult = dialog.locator("li a").last();

  await close.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(lastResult).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});
