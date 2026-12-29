import { expect, test } from "./fixtures.js";
import { appUrl, gotoApp } from "./helpers.js";

test("browser-local library creates, edits, persists, and deletes a song", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);

  const libraries = page.getByRole("region", { name: "Libraries" });
  const localCard = libraries
    .locator("section")
    .filter({ hasText: "Local" })
    .first();
  await expect(localCard).toBeVisible();
  await localCard.getByRole("link", { name: "Local" }).click();
  await page.getByRole("button", { name: "New song", exact: true }).click();

  await page.getByRole("textbox", { name: "File path" }).fill("local-song.cho");
  await page
    .getByRole("textbox", { name: "Source" })
    .fill(
      "{title: My Local Song}\n{artist: Local Artist}\n\n[G]Hello local world\n",
    );
  await page.getByRole("button", { name: "Save", exact: true }).click();

  await expect(
    page.getByRole("heading", { name: "My Local Song" }),
  ).toBeVisible();
  await expect(page.getByText("Hello local world")).toBeVisible();
  await expect(page.locator("header.song-topbar")).toBeVisible();

  const localBrowser = appUrl(server.localUrl, "/lib/local:library");
  await gotoApp(page, localBrowser);
  await expect(
    page.getByRole("link", { name: "local-song.cho" }),
  ).toBeVisible();

  await page.reload();
  await page.getByRole("link", { name: "local-song.cho" }).click();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Delete song" })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Libraries", exact: true }).first(),
  ).toBeVisible();

  await gotoApp(page, localBrowser);
  await expect(page.getByText("This folder is empty.")).toBeVisible();
});

test("opening local files via fallback input displays ChordPro songs", async ({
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
      name: "fallback-opened.cho",
      mimeType: "text/plain",
      buffer: Buffer.from(
        "{title: Fallback Opened Song}\n\n[C]Opened from disk\n",
      ),
    });

  await expect(
    page.getByRole("heading", { name: "Fallback Opened Song" }),
  ).toBeVisible();
  await expect(page.getByText("Opened from disk")).toBeVisible();
});

test("browser-local library falls back to IndexedDB when OPFS is disabled", async ({
  page,
  server,
}) => {
  await page.addInitScript(() => {
    (
      window as unknown as { __MUSICOCIEL_DISABLE_OPFS__?: boolean }
    ).__MUSICOCIEL_DISABLE_OPFS__ = true;
  });
  await gotoApp(page, server.localUrl);

  const libraries = page.getByRole("region", { name: "Libraries" });
  const localCard = libraries
    .locator("section")
    .filter({ hasText: "Local" })
    .first();
  await expect(localCard).toBeVisible();
  await localCard.getByRole("link", { name: "Local" }).click();
  await page.getByRole("button", { name: "New song", exact: true }).click();

  await page
    .getByRole("textbox", { name: "File path" })
    .fill("idb-fallback.cho");
  await page
    .getByRole("textbox", { name: "Source" })
    .fill("{title: IndexedDB Fallback Song}\n\n[D]Saved in IndexedDB\n");
  await page.getByRole("button", { name: "Save", exact: true }).click();

  await expect(
    page.getByRole("heading", { name: "IndexedDB Fallback Song" }),
  ).toBeVisible();
  await expect(page.locator("header.song-topbar")).toBeVisible();
  await gotoApp(page, appUrl(server.localUrl, "/lib/local:library"));
  await page.reload();
  await expect(
    page.getByRole("link", { name: "idb-fallback.cho" }),
  ).toBeVisible();
});
