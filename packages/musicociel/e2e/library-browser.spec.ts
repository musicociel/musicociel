import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { appPath, appUrl, gotoApp } from "./helpers.js";

const binary = Buffer.from([0, 255, 128, 10, 13, 200]);

function row(page: Page, name: string) {
  return page.getByRole("main").getByRole("listitem").filter({ hasText: name });
}

async function action(page: Page, name: string, label: string) {
  await page.getByRole("button", { name: `Actions for ${name}` }).click();
  await row(page, name)
    .getByRole("button", { name: label, exact: true })
    .click();
}

async function dropFile(page: Page, selector: string, name: string) {
  const dataTransfer = await page.evaluateHandle((fileName) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["dropped"], fileName));
    return transfer;
  }, name);
  await page.dispatchEvent(selector, "dragover", { dataTransfer });
  await page.dispatchEvent(selector, "drop", { dataTransfer });
}

async function exerciseBrowser(page: Page, rootUrl: string, library: string) {
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "New folder" }).click();
  const create = page.getByRole("dialog", { name: "New folder" });
  await create.getByLabel("Folder name").fill("edit");
  await create.getByRole("button", { name: "Create", exact: true }).click();
  // A folder named like a sibling route still opens in the browser.
  await main.getByRole("link", { name: "edit", exact: true }).click();
  await expect(main.getByText("This folder is empty.")).toBeVisible();

  await page.getByTestId("library-upload").setInputFiles({
    name: "C# #1.bin",
    mimeType: "application/octet-stream",
    buffer: binary,
  });
  await expect(row(page, "C# #1.bin")).toBeVisible();

  const downloading = page.waitForEvent("download");
  await main.getByRole("button", { name: "C# #1.bin", exact: true }).click();
  const download = await downloading;
  expect(await readFile(await download.path())).toEqual(binary);

  await dropFile(page, "main ul", "dropped.txt");
  await expect(row(page, "dropped.txt")).toBeVisible();

  await action(page, "dropped.txt", "Rename");
  const rename = page.getByRole("dialog", { name: "Rename" });
  await rename.getByLabel("New name").fill("C# #1.bin");
  await rename.getByRole("button", { name: "Rename" }).click();
  await expect(rename.getByRole("alert")).toBeVisible();
  await rename.getByLabel("New name").fill("renamed.txt");
  await rename.getByRole("button", { name: "Rename" }).click();
  await expect(row(page, "renamed.txt")).toBeVisible();
  await expect(row(page, "dropped.txt")).toHaveCount(0);

  await gotoApp(page, rootUrl);
  await action(page, "edit", "Rename");
  await rename.getByLabel("New name").fill("kept #2");
  await rename.getByRole("button", { name: "Rename" }).click();
  await main.getByRole("link", { name: "kept #2" }).click();
  await expect(row(page, "renamed.txt")).toBeVisible();
  await expect(row(page, "C# #1.bin")).toBeVisible();

  await action(page, "renamed.txt", "Delete");
  await page
    .getByRole("dialog", { name: "Delete" })
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(row(page, "renamed.txt")).toHaveCount(0);

  await gotoApp(page, rootUrl);
  await action(page, "kept #2", "Rename");
  await rename.getByLabel("New name").fill("songs kept");
  await rename.getByRole("button", { name: "Rename" }).click();
  await main.getByRole("link", { name: "songs kept" }).click();
  await main.getByRole("button", { name: "New song" }).click();
  await expect(page.getByLabel("File path")).toHaveValue("songs kept/");
  await page.getByLabel("File path").fill("songs kept/new-one");
  await page
    .getByRole("textbox", { name: "Source" })
    .fill("{title: Browser Song}\n\n[C]Made here\n");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/song\/songs%20kept\/new-one\.cho$/u);
  await expect(page.getByText("Made here").first()).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect
    .poll(() => decodeURIComponent(appPath(page.url())))
    .toBe(`/lib/${library}/songs kept`);

  await gotoApp(page, rootUrl);
  await action(page, "songs kept", "Delete");
  await page
    .getByRole("dialog", { name: "Delete" })
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(row(page, "songs kept")).toHaveCount(0);
}

test("home lists libraries and buttons without a song table", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);
  const main = page.getByRole("main");
  const libraries = main.getByRole("region", { name: "Libraries" });
  await expect(
    libraries.getByRole("link", { name: "e2e", exact: true }),
  ).toBeVisible();
  await expect(main.getByRole("table")).toHaveCount(0);
  await expect(main.getByRole("textbox")).toHaveCount(0);
  for (const name of ["New song", "New setlist", "New session"])
    await expect(main.getByText(name, { exact: true })).toBeVisible();
  await libraries.getByRole("link", { name: "e2e", exact: true }).click();
  await expect(
    main.getByRole("navigation", { name: "Folder path" }),
  ).toBeVisible();
});

for (const [kind, library] of [
  ["server", "e2e"],
  ["browser-local", "local:library"],
] as const) {
  test(`${kind} library files can be managed`, async ({ page, server }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, "showSaveFilePicker", {
        value: undefined,
        configurable: true,
      });
    });
    const rootUrl = appUrl(server.localUrl, `/lib/${library}`);
    await gotoApp(page, rootUrl);
    await exerciseBrowser(page, rootUrl, library);
  });
}

test("song and setlist pages return to library browsing", async ({
  page,
  server,
}) => {
  const rootUrl = appUrl(server.localUrl, "/lib/e2e");
  await gotoApp(page, rootUrl);
  const main = page.getByRole("main");

  await main.getByRole("link", { name: "amazing-grace.cho" }).click();
  await expect(page).toHaveURL(/\/lib\/e2e\/song\/amazing-grace\.cho$/u);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect.poll(() => appPath(page.url())).toBe("/lib/e2e");
  await expect(
    main.getByRole("link", { name: "amazing-grace.cho" }),
  ).toBeVisible();

  await main.getByRole("link", { name: "e2e.setlist.musicociel" }).click();
  await expect(page).toHaveURL(
    /\/lib\/e2e\/setlist\/e2e\.setlist\.musicociel$/u,
  );
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect.poll(() => appPath(page.url())).toBe("/lib/e2e");
  await expect(
    main.getByRole("link", { name: "e2e.setlist.musicociel" }),
  ).toBeVisible();
});

test("top search switches to setlists and starts a session from one", async ({
  page,
  server,
}) => {
  await gotoApp(page, server.localUrl);
  const open = () =>
    page.getByRole("button", { name: "Search", exact: true }).click();
  await open();
  const search = page.getByRole("dialog", { name: "Search" });
  await expect(search.getByRole("button", { name: "Songs" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await search.getByRole("button", { name: "Setlists" }).click();
  await search
    .getByRole("searchbox", { name: "Search setlists" })
    .fill("E2E setlist");
  await expect(search.locator('a[href*="/song/"]')).toHaveCount(0);
  await search.getByRole("link", { name: /E2E setlist/u }).click();
  await expect(page).toHaveURL(/\/lib\/e2e\/setlist\//u);
  await expect(search).toHaveCount(0);

  await gotoApp(page, server.localUrl);
  await open();
  await expect(
    search.getByRole("searchbox", { name: /Search songs/u }),
  ).toBeVisible();
  await search.getByRole("button", { name: "Setlists" }).click();
  await search.getByRole("button", { name: "Start session" }).first().click();
  const dialog = page.getByRole("dialog", { name: "New session" });
  await expect(dialog.getByLabel("Session name")).toHaveValue("E2E setlist");
  await dialog.getByRole("button", { name: "Create session" }).click();
  await expect(page).toHaveURL(/#\/session\//u);
  await expect(search).toHaveCount(0);
});
