import { gotoApp } from "./helpers.js";
import { expect, test } from "./fixtures.js";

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
