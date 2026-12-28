import { expect, test } from "./fixtures.js";
import { appUrl, gotoApp } from "./helpers.js";

test("copies a song from server library to browser-local library and downloads it", async ({
  page,
  server,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "showSaveFilePicker", {
      value: undefined,
      configurable: true,
    });
  });
  await gotoApp(page, server.localUrl);

  await page.getByRole("button", { name: "Search", exact: true }).click();
  const firstSongLink = page
    .getByRole("dialog", { name: "Search" })
    .locator('a[href*="/song/"]')
    .first();
  const songTitle = (await firstSongLink.textContent())?.trim() ?? "";
  expect(songTitle.length).toBeGreaterThan(0);
  await firstSongLink.click();

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page
    .getByRole("button", { name: "Copy to library", exact: true })
    .click();

  const dialog = page.getByRole("dialog", { name: "Copy to library" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Target library").selectOption({ label: "Local" });
  await dialog.getByLabel("File path").fill("copied-song.cho");
  await dialog.getByRole("button", { name: "Copy", exact: true }).click();

  await expect(page.getByText("Copied to Local.")).toBeVisible();

  await page.getByRole("button", { name: "More", exact: true }).click();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Download" })
    .getByRole("button", { name: "Download", exact: true })
    .click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.(cho|opensong|xml|txt)$/iu);
});

test("copies an opened local file into a writable server library", async ({
  page,
  server,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "showOpenFilePicker", {
      value: undefined,
      configurable: true,
    });
  });
  await gotoApp(page, server.localUrl);

  const libraries = page.getByRole("region", { name: "Libraries" });
  await libraries
    .locator('input[type="file"][aria-label="Open file"]')
    .setInputFiles({
      name: "upload-me.cho",
      mimeType: "text/plain",
      buffer: Buffer.from(
        "{title: Uploaded From Local}\n\n[G]Synced to server\n",
      ),
    });

  await expect(
    page.getByRole("heading", { name: "Uploaded From Local" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "More", exact: true }).click();
  await page
    .getByRole("button", { name: "Copy to library", exact: true })
    .click();

  const dialog = page.getByRole("dialog", { name: "Copy to library" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(page.getByText(/Copied to /u)).toBeVisible();

  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e"));
  await expect(page.getByRole("link", { name: "upload-me.cho" })).toBeVisible();
});
