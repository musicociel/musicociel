import { expect, test } from "./fixtures.js";
import {
  desktopViewport,
  expectPageFits,
  openSessionPanel,
  startSession,
} from "./helpers.js";

test("phone home and create-link sheet fit a 390px viewport", async ({
  page,
  server,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.localUrl);
  await expect(page.getByText("E2E setlist", { exact: true })).toBeVisible();
  await expectPageFits(page);

  await page.setViewportSize(desktopViewport);
  await startSession(page, server, "Phone layout leader", server.localUrl);
  await page.setViewportSize({ width: 390, height: 844 });
  await expectPageFits(page);
  await openSessionPanel(page);
  await page.getByRole("tab", { name: "Share", exact: true }).click();
  await page.getByRole("button", { name: "Create access link" }).click();
  const dialog = page.getByRole("dialog", { name: "Create access link" });
  await expect(dialog).toBeVisible();
  await expectPageFits(page);
  const fits = await dialog.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= window.innerWidth;
  });
  expect(fits).toBe(true);
});
