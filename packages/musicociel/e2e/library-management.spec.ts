import { execFileSync } from "node:child_process";
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
  createGuestPass,
  desktopViewport,
  phoneViewport,
  redeemGuestPass,
  setPseudo,
} from "./helpers.js";

async function openLibraryActions(page: Page, name: string): Promise<void> {
  const librariesButton = page.getByRole("button", {
    name: "Libraries",
    exact: true,
  });
  if ((await librariesButton.getAttribute("aria-expanded")) !== "true")
    await librariesButton.click();
  await page
    .locator("summary")
    .filter({ hasText: `Actions for ${name}` })
    .click();
}

async function openNewFileMenu(page: Page): Promise<void> {
  const librariesButton = page.getByRole("button", {
    name: "Libraries",
    exact: true,
  });
  if ((await librariesButton.getAttribute("aria-expanded")) !== "true")
    await librariesButton.click();
  await page
    .locator("summary")
    .filter({ hasText: "New song, New setlist" })
    .click();
}

test("private library links, song and setlist deletion, author, and removal", async ({
  browser,
  emptyServer,
  page,
}) => {
  const contexts: BrowserContext[] = [];
  await page.setViewportSize(desktopViewport);
  await page.goto(emptyServer.localUrl);
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: /^Your name/u }).click();
  await setPseudo(page, "E2E Library Author");

  await page.getByRole("button", { name: "Libraries", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Add a library", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Add a library", exact: true })
    .click();
  const addDialog = page.getByRole("dialog", { name: "Add a library" });
  await expect(addDialog.getByRole("checkbox")).not.toBeChecked();
  await addDialog.getByLabel("Library name", { exact: true }).fill("private");
  await addDialog
    .getByRole("button", { name: "Create library", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "private", exact: true }),
  ).toBeVisible();

  await openNewFileMenu(page);
  await page
    .getByRole("dialog", { name: "Libraries" })
    .getByRole("link", { name: "New song", exact: true })
    .click();
  await page.getByLabel("File path", { exact: true }).fill("songs/private.cho");
  await page
    .getByRole("textbox", { name: "Source", exact: true })
    .fill("{title: Private Song}\n\n[C]Private lyrics\n");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForURL(
    (url) => url.pathname === "/lib/private/song/songs/private.cho",
  );
  await expect(page.getByText("Private lyrics").first()).toBeVisible();

  const libraryPath = join(emptyServer.dataDir, "libraries", "private");
  const authorBeforeDelete = execFileSync(
    "git",
    ["log", "-1", "--format=%an"],
    { cwd: libraryPath, encoding: "utf8" },
  ).trim();
  expect(authorBeforeDelete).toBe("E2E Library Author");

  await page.goto(emptyServer.localUrl);
  await openLibraryActions(page, "private");
  await page.getByRole("menuitem", { name: "Access", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "Access: private" }),
  ).toBeVisible();
  const readPass = await createGuestPass(page, {
    label: "Private library read",
    scope: "library:private",
    roles: ["viewer"],
  });
  const readCard = page
    .getByRole("listitem")
    .filter({ has: page.getByText("Private library read", { exact: true }) });
  await expect(readCard.getByText(/^Library:/u)).toHaveCount(0);
  expect(readPass.grants).toEqual([
    { scope: "library:private", roles: ["viewer"] },
  ]);

  const guestContext = await browser.newContext({
    serviceWorkers: "block",
    viewport: desktopViewport,
  });
  contexts.push(guestContext);
  const guest = await guestContext.newPage();
  const restrictedBaseUrl = `http://musicociel-test.localhost:${emptyServer.port}`;
  await guest.goto(restrictedBaseUrl);
  await expect(
    guest.getByRole("heading", { name: "private", exact: true }),
  ).toHaveCount(0);
  const fileUrl = `${restrictedBaseUrl}/api/libraries/private/files/songs/private.cho`;
  expect((await guest.request.get(fileUrl)).status()).toBe(404);
  await redeemGuestPass(guest, emptyServer, readPass.secret, restrictedBaseUrl);
  await guest.getByRole("button", { name: "Libraries", exact: true }).click();
  await expect(
    guest.getByRole("heading", { name: "private", exact: true }),
  ).toBeVisible();
  expect(
    await guest.evaluate(async (url) => (await fetch(url)).status, fileUrl),
  ).toBe(200);
  await guest.goto(`${restrictedBaseUrl}/lib/private/song/songs/private.cho`);
  await expect(guest.getByText("Private lyrics").first()).toBeVisible();

  await page.goto(`${emptyServer.localUrl}/lib/private/song/songs/private.cho`);
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  const deleteDialog = page.getByRole("dialog", { name: "Delete song" });
  await expect(deleteDialog.getByText("Delete this song?")).toBeVisible();
  await deleteDialog
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await page.waitForURL((url) => url.pathname === "/");
  await expect(page.getByText("No songs yet.", { exact: true })).toBeVisible();
  const authorAfterDelete = execFileSync("git", ["log", "-1", "--format=%an"], {
    cwd: libraryPath,
    encoding: "utf8",
  }).trim();
  expect(authorAfterDelete).toBe("E2E Library Author");

  await openNewFileMenu(page);
  await page.getByRole("link", { name: "New setlist", exact: true }).click();
  await page
    .getByLabel("File path", { exact: true })
    .fill("setlists/private.musicociel");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.locator('summary[aria-label="Actions"]').click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  const deleteSetlistDialog = page.getByRole("dialog", {
    name: "Delete setlist",
  });
  await expect(deleteSetlistDialog).toBeVisible();
  await deleteSetlistDialog
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await page.waitForURL((url) => url.pathname === "/");

  await openLibraryActions(page, "private");
  await page
    .getByRole("menuitem", { name: "Remove library", exact: true })
    .click();
  const removeDialog = page.getByRole("dialog", { name: "Remove library" });
  await expect(
    removeDialog.getByText(
      "Remove private? Its files will remain in the server data directory.",
    ),
  ).toBeVisible();
  await removeDialog
    .getByRole("button", { name: "Remove library", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "private", exact: true }),
  ).toHaveCount(0);
  const archivedLibraries = await readdir(
    join(emptyServer.dataDir, "libraries-removed"),
  );
  expect(archivedLibraries.some((name) => name.startsWith("private-"))).toBe(
    true,
  );
  await Promise.all(contexts.map((context) => context.close()));
});

test("captures empty library-management screens", async ({
  emptyServer,
  page,
}) => {
  const screenshotDir = process.env.MUSICOCIEL_SCREENSHOT_DIR;
  test.skip(!screenshotDir, "Screenshot output path was not requested");
  const outputDir = screenshotDir ?? "";
  await mkdir(outputDir, { recursive: true });
  await page.addInitScript(() =>
    localStorage.setItem("musicociel.theme", "light"),
  );

  for (const [size, filename] of [
    [phoneViewport, "empty-home-390x844.png"],
    [desktopViewport, "empty-home-1280x800.png"],
  ] as const) {
    await page.setViewportSize(size);
    await page.goto(emptyServer.localUrl);
    await page.getByRole("button", { name: "Libraries", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Add a library", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      )
      .toBe(true);
    await page.screenshot({
      path: join(outputDir, filename),
      animations: "disabled",
    });
  }
});

test("captures library-management sheets and the private plus CLI home", async ({
  page,
  server,
}) => {
  const screenshotDir = process.env.MUSICOCIEL_SCREENSHOT_DIR;
  test.skip(!screenshotDir, "Screenshot output path was not requested");
  const outputDir = screenshotDir ?? "";
  await mkdir(outputDir, { recursive: true });
  await page.addInitScript(() =>
    localStorage.setItem("musicociel.theme", "light"),
  );
  await page.setViewportSize(phoneViewport);
  await page.goto(server.localUrl);
  await page.getByRole("button", { name: "Libraries", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "e2e", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Loading", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Syncing", { exact: true })).toHaveCount(0);
  await page
    .getByRole("button", { name: "Add a library", exact: true })
    .click();
  const addDialog = page.getByRole("dialog", { name: "Add a library" });
  await expect(addDialog).toBeVisible();
  await expect(addDialog.getByRole("checkbox")).not.toBeChecked();
  for (const [size, filename] of [
    [phoneViewport, "add-library-390x844.png"],
    [desktopViewport, "add-library-1280x800.png"],
  ] as const) {
    await page.setViewportSize(size);
    await page.screenshot({
      path: join(outputDir, filename),
      animations: "disabled",
    });
  }
  await addDialog.getByLabel("Library name", { exact: true }).fill("private");
  await addDialog
    .getByRole("button", { name: "Create library", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "private", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "e2e", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Private library")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    )
    .toBe(true);
  for (const [size, filename] of [
    [phoneViewport, "libraries-private-cli-390x844.png"],
    [desktopViewport, "libraries-private-cli-1280x800.png"],
  ] as const) {
    await page.setViewportSize(size);
    await page.screenshot({
      path: join(outputDir, filename),
      animations: "disabled",
    });
  }
  await openLibraryActions(page, "e2e");
  await expect(page.getByText("Configured on the command line")).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Make private", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("menuitem", { name: "Remove library", exact: true }),
  ).toHaveCount(0);
  await openLibraryActions(page, "e2e");

  await openLibraryActions(page, "private");
  await page.getByRole("menuitem", { name: "Access", exact: true }).click();
  const accessDialog = page.getByRole("dialog", { name: "Access: private" });
  await expect(accessDialog).toBeVisible();
  await expect(accessDialog.getByText("Devices with access")).toBeVisible();
  for (const [size, filename] of [
    [phoneViewport, "library-access-390x844.png"],
    [desktopViewport, "library-access-1280x800.png"],
  ] as const) {
    await page.setViewportSize(size);
    await page.screenshot({
      path: join(outputDir, filename),
      animations: "disabled",
    });
  }

  await page.goto(`${server.localUrl}/lib/private/edit/new`);
  await page.getByLabel("File path", { exact: true }).fill("songs/private.cho");
  await page
    .getByRole("textbox", { name: "Source", exact: true })
    .fill("{title: Private Song}\n\n[C]Private lyrics\n");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForURL(
    (url) => url.pathname === "/lib/private/song/songs/private.cho",
  );
  await expect(page.getByText("Private lyrics").first()).toBeVisible();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "Delete song" });
  await expect(confirmation).toBeVisible();
  for (const [size, filename] of [
    [phoneViewport, "delete-song-confirmation-390x844.png"],
    [desktopViewport, "delete-song-confirmation-1280x800.png"],
  ] as const) {
    await page.setViewportSize(size);
    await page.screenshot({
      path: join(outputDir, filename),
      animations: "disabled",
    });
  }
});
