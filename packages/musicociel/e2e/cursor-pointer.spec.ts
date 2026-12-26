import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { appUrl, openSessionPanel, startSession, gotoApp } from "./helpers.js";

async function expectEnabledControlsHavePointerCursor(
  page: Page,
): Promise<void> {
  const controls = page.locator(
    'button:not(:disabled), [role="button"]:not([aria-disabled="true"]), a[href]:not([aria-disabled="true"]), select:not(:disabled)',
  );
  const count = await controls.count();
  for (let index = 0; index < count; index += 1) {
    const control = controls.nth(index);
    if (await control.isVisible())
      await expect(control).toHaveCSS("cursor", "pointer");
  }
}

test("enabled controls use pointer cursors across the app", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);
  await expectEnabledControlsHavePointerCursor(page);

  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/amazing-grace.cho"),
  );
  await expect(
    page.getByRole("heading", { name: "Amazing Grace", exact: true }),
  ).toBeVisible();
  await expectEnabledControlsHavePointerCursor(page);

  await startSession(page, server, "Cursor audit");
  await expectEnabledControlsHavePointerCursor(page);
  await openSessionPanel(page);
  await expectEnabledControlsHavePointerCursor(page);

  await page.getByRole("button", { name: "Add song", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Search" })).toBeVisible();
  await expectEnabledControlsHavePointerCursor(page);
});
