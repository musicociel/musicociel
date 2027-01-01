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
  await localCard
    .getByRole("link", { name: "New song in Local", exact: true })
    .click();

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

test("browser-local library has an aligned actions menu and visual rename", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);

  const libraries = page.getByRole("region", { name: "Libraries" });
  const localCard = libraries
    .locator("section")
    .filter({ hasText: "Local" })
    .first();
  const remoteCard = libraries
    .locator("section")
    .filter({ hasText: "e2e" })
    .first();
  await expect(localCard).toBeVisible();
  await expect(remoteCard).toBeVisible();

  const localActions = localCard.getByRole("button", {
    name: "Actions for Local",
    exact: true,
  });
  const remoteActions = remoteCard.getByRole("button", {
    name: "Actions for e2e",
    exact: true,
  });
  await expect(localActions).toBeVisible();
  await expect(remoteActions).toBeVisible();
  const localBox = await localActions.boundingBox();
  const remoteBox = await remoteActions.boundingBox();
  expect(localBox).not.toBeNull();
  expect(remoteBox).not.toBeNull();
  expect(
    Math.abs(localBox!.x + localBox!.width - (remoteBox!.x + remoteBox!.width)),
  ).toBeLessThanOrEqual(1);

  await localActions.click();
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
  const renameDialog = page.getByRole("dialog", { name: "Rename library" });
  await expect(
    renameDialog.getByLabel("Library name", { exact: true }),
  ).toHaveValue("Local");
  await renameDialog
    .getByLabel("Library name", { exact: true })
    .fill("Band songs");
  await renameDialog
    .getByRole("button", { name: "Rename", exact: true })
    .click();

  const renamedLink = libraries.getByRole("link", {
    name: "Band songs",
    exact: true,
  });
  await expect(renamedLink).toBeVisible();
  await expect(renamedLink).toHaveAttribute("href", /\/lib\/local:library/u);
  await page.reload();
  await expect(
    libraries.getByRole("link", { name: "Band songs", exact: true }),
  ).toBeVisible();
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

  await page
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

test("browser-local library persists songs over the advertised HTTP URL", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.url);

  const libraries = page.getByRole("region", { name: "Libraries" });
  const localCard = libraries
    .locator("section")
    .filter({ hasText: "Local" })
    .first();
  await expect(localCard).toBeVisible();
  await localCard.getByRole("link", { name: "Local", exact: true }).click();
  await page.getByRole("link", { name: "New song", exact: true }).click();

  await page.getByRole("textbox", { name: "File path" }).fill("idb-http.cho");
  await page
    .getByRole("textbox", { name: "Source" })
    .fill("{title: IndexedDB HTTP Song}\n\n[D]Saved in IndexedDB\n");
  await page.getByRole("button", { name: "Save", exact: true }).click();

  await expect(
    page.getByRole("heading", { name: "IndexedDB HTTP Song" }),
  ).toBeVisible();
  await expect(page.locator("header.song-topbar")).toBeVisible();
  await gotoApp(page, appUrl(server.url, "/lib/local:library"));
  await page.reload();
  await expect(page.getByRole("link", { name: "idb-http.cho" })).toBeVisible();
});
