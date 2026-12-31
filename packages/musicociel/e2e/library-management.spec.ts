import { execFileSync } from "node:child_process";
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
  addUserViaAccess,
  appUrl,
  authenticateAsAdmin,
  createGuestPass,
  clickPopup,
  desktopViewport,
  openLibraryActions,
  openMoreMenu,
  phoneViewport,
  redeemGuestPass,
  gotoApp,
  signIn,
  waitForAppUrl,
} from "./helpers.js";

test("anonymous users edit a consistently named device identity", async ({
  anonymousServer,
  page,
}) => {
  await gotoApp(page, anonymousServer.localUrl);
  const menu = await openMoreMenu(page);
  await menu.getByRole("button", { name: /^Device name/u }).click();
  const dialog = page.getByRole("dialog", { name: "Device name" });
  await expect(dialog.getByLabel("Device name")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
});

test("signed-in accounts hide the editable device name menu row", async ({
  emptyServer,
  page,
}) => {
  await authenticateAsAdmin(page, emptyServer);
  const menu = await openMoreMenu(page);
  await expect(menu.getByRole("link", { name: /^Account/u })).toBeVisible();
  await expect(menu.getByRole("button", { name: /^Device name/u })).toHaveCount(
    0,
  );
});

test("users with createLibraries see the add-library action", async ({
  browser,
  emptyServer,
  page,
}) => {
  const username = "library-creator";
  const password = "library-creator-password";
  await authenticateAsAdmin(page, emptyServer);
  const userId = await addUserViaAccess(page, emptyServer, {
    username,
    name: "Library Creator",
    password,
  });
  const grant = await page
    .context()
    .request.put(`${emptyServer.localUrl}/api/auth/grants`, {
      data: {
        subject: `user:${userId}`,
        scope: "server",
        roles: ["createLibraries"],
      },
    });
  expect(grant.ok()).toBe(true);

  const userContext = await browser.newContext();
  try {
    const userPage = await userContext.newPage();
    await signIn(userPage, emptyServer.localUrl, username, password);
    await expect(
      userPage.getByRole("button", { name: "Add a library", exact: true }),
    ).toBeVisible();
  } finally {
    await userContext.close();
  }
});

test("private library links, song and setlist deletion, author, and removal", async ({
  browser,
  emptyServer,
  page,
}) => {
  const contexts: BrowserContext[] = [];
  await page.setViewportSize(desktopViewport);
  await gotoApp(page, appUrl(emptyServer.localUrl, "/auth/account"));
  await page.getByLabel("Display name").fill("E2E Library Author");
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect(page.getByText("Profile saved.", { exact: true })).toBeVisible();
  await gotoApp(page, emptyServer.localUrl);

  await expect(
    page.getByRole("button", { name: "Add a library", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Add a library", exact: true })
    .click();
  const addDialog = page.getByRole("dialog", { name: "Add a library" });
  await expect(addDialog.getByRole("checkbox")).toHaveCount(0);
  await addDialog.getByLabel("Library name", { exact: true }).fill("private");
  await addDialog
    .getByRole("button", { name: "Create library", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "private", exact: true }),
  ).toBeVisible();

  await page.getByRole("link", { name: "private", exact: true }).click();
  await page.getByRole("link", { name: "New song", exact: true }).click();
  await page.getByLabel("File path", { exact: true }).fill("songs/private.cho");
  await page
    .getByRole("textbox", { name: "Source", exact: true })
    .fill("{title: Private Song}\n\n[C]Private lyrics\n");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await waitForAppUrl(
    page,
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

  await gotoApp(page, emptyServer.localUrl);
  await openLibraryActions(page, "private");
  await expect(page.getByRole("menuitem")).toHaveCount(3);
  await expect(
    page.getByRole("menuitem", { name: "Make public", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("menuitem", { name: "Make private", exact: true }),
  ).toHaveCount(0);
  const accessPage = await clickPopup(
    page,
    page.getByRole("menuitem", { name: "Manage access", exact: true }),
  );
  await expect(
    accessPage.getByRole("heading", { name: "Add access", exact: true }),
  ).toBeVisible();
  await accessPage.close();
  const readPass = await createGuestPass(page, {
    label: "Private library read",
    scope: "library:private",
    roles: ["viewer"],
  });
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
  await gotoApp(guest, restrictedBaseUrl);
  await expect(
    guest.getByRole("heading", { name: "private", exact: true }),
  ).toHaveCount(0);
  const fileUrl = `${restrictedBaseUrl}/api/libraries/private/files/songs/private.cho`;
  expect((await guest.request.get(fileUrl)).status()).toBe(404);
  await redeemGuestPass(guest, emptyServer, readPass.secret, restrictedBaseUrl);
  await expect(
    guest.getByRole("heading", { name: "private", exact: true }),
  ).toBeVisible();
  expect(
    await guest.evaluate(async (url) => (await fetch(url)).status, fileUrl),
  ).toBe(200);
  await gotoApp(
    guest,
    appUrl(restrictedBaseUrl, "/lib/private/song/songs/private.cho"),
  );
  await expect(guest.getByText("Private lyrics").first()).toBeVisible();

  await gotoApp(
    page,
    appUrl(emptyServer.localUrl, "/lib/private/song/songs/private.cho"),
  );
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  const deleteDialog = page.getByRole("dialog", { name: "Delete song" });
  await expect(deleteDialog.getByText("Delete this song?")).toBeVisible();
  await deleteDialog
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await waitForAppUrl(page, (url) => url.pathname === "/");
  const privateFiles = appUrl(emptyServer.localUrl, "/lib/private");
  await gotoApp(page, privateFiles);
  await expect(page.getByText("This folder is empty.")).toBeVisible();
  const authorAfterDelete = execFileSync("git", ["log", "-1", "--format=%an"], {
    cwd: libraryPath,
    encoding: "utf8",
  }).trim();
  expect(authorAfterDelete).toBe("E2E Library Author");

  await page.getByRole("link", { name: "New setlist", exact: true }).click();
  await page
    .getByLabel("File path", { exact: true })
    .fill("setlists/private.musicociel");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await waitForAppUrl(
    page,
    (url) =>
      url.pathname === "/lib/private/setlist/setlists/private.musicociel",
  );
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  const deleteSetlistDialog = page.getByRole("dialog", {
    name: "Delete setlist",
  });
  await expect(deleteSetlistDialog).toBeVisible();
  await deleteSetlistDialog
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await waitForAppUrl(page, (url) => url.pathname === "/");

  await openLibraryActions(page, "private");
  await page.getByRole("menuitem", { name: "Remove", exact: true }).click();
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
    await gotoApp(page, emptyServer.localUrl);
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
  await gotoApp(page, server.localUrl);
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
  await expect(addDialog.getByRole("checkbox")).toHaveCount(0);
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
  await expect(
    page.getByText("Configured on the command line", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("menuitem", { name: "Make private", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("menuitem", { name: "Remove", exact: true }),
  ).toHaveCount(0);
  await openLibraryActions(page, "e2e");

  await openLibraryActions(page, "private");
  const libraryAccessPage = await clickPopup(
    page,
    page.getByRole("menuitem", { name: "Manage access", exact: true }),
  );
  const accessDialog = libraryAccessPage.getByRole("main");
  await expect(
    accessDialog.getByRole("heading", {
      name: "Library: private",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    accessDialog.getByText("Who has access?", { exact: true }),
  ).toBeVisible();
  for (const [size, filename] of [
    [phoneViewport, "library-access-390x844.png"],
    [desktopViewport, "library-access-1280x800.png"],
  ] as const) {
    await libraryAccessPage.setViewportSize(size);
    await libraryAccessPage.screenshot({
      path: join(outputDir, filename),
      animations: "disabled",
    });
  }
  await libraryAccessPage.close();

  await gotoApp(page, appUrl(server.localUrl, "/lib/private/edit"));
  await page.getByLabel("File path", { exact: true }).fill("songs/private.cho");
  await page
    .getByRole("textbox", { name: "Source", exact: true })
    .fill("{title: Private Song}\n\n[C]Private lyrics\n");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await waitForAppUrl(
    page,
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
