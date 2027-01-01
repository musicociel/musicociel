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
  appPath,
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

test("users with createLibraries create and manage owned libraries", async ({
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
    await userPage
      .getByRole("button", { name: "Add a library", exact: true })
      .click();
    const addDialog = userPage.getByRole("dialog", { name: "Add a library" });
    await addDialog.getByLabel("Library name", { exact: true }).fill("owned");
    await addDialog
      .getByRole("button", { name: "Create library", exact: true })
      .click();
    await expect(
      userPage.getByRole("heading", { name: "owned", exact: true }),
    ).toBeVisible();

    await openLibraryActions(userPage, "owned");
    await expect(
      userPage.getByRole("menuitem", { name: "Rename", exact: true }),
    ).toBeVisible();
    await expect(
      userPage.getByRole("menuitem", { name: "Manage access", exact: true }),
    ).toBeVisible();
    await userPage
      .getByRole("menuitem", { name: "Remove", exact: true })
      .click();
    const removeDialog = userPage.getByRole("dialog", {
      name: "Remove library",
    });
    await expect(removeDialog).toBeVisible();
    await removeDialog
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
  } finally {
    await userContext.close();
  }
});

test("renames a managed library while keeping its stable route", async ({
  emptyServer,
  page,
}) => {
  await gotoApp(page, emptyServer.localUrl);
  await page
    .getByRole("button", { name: "Add a library", exact: true })
    .click();
  const addDialog = page.getByRole("dialog", { name: "Add a library" });
  await addDialog.getByLabel("Library name", { exact: true }).fill("songbook");
  await addDialog
    .getByRole("button", { name: "Create library", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "songbook", exact: true }),
  ).toBeVisible();
  const libraryId = await page.evaluate(async () => {
    const libraries = (await (
      await fetch("/api/libraries", { cache: "no-store" })
    ).json()) as Array<{ id: string; name: string }>;
    return libraries.find((library) => library.name === "songbook")!.id;
  });
  const writeSong = await page.request.put(
    `${emptyServer.localUrl}/api/libraries/${encodeURIComponent(libraryId)}/files/song.cho`,
    {
      data: "{title: Stable Route}\n\n[C]Still here\n",
      headers: { "Content-Type": "text/plain" },
    },
  );
  expect(writeSong.status()).toBe(200);

  await openLibraryActions(page, "songbook");
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
  const renameDialog = page.getByRole("dialog", { name: "Rename library" });
  const nameInput = renameDialog.getByLabel("Library name", { exact: true });
  await expect(nameInput).toBeFocused();
  await expect(nameInput).toHaveValue("songbook");
  const screenshotDir = process.env.MUSICOCIEL_SCREENSHOT_DIR;
  if (screenshotDir) {
    await mkdir(screenshotDir, { recursive: true });
    for (const [size, filename] of [
      [phoneViewport, "rename-library-390x844.png"],
      [desktopViewport, "rename-library-1280x800.png"],
    ] as const) {
      await page.setViewportSize(size);
      await page.screenshot({
        path: join(screenshotDir, filename),
        animations: "disabled",
      });
    }
  }
  await nameInput.fill("renamed-book");
  await renameDialog
    .getByRole("button", { name: "Rename", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "renamed-book", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "songbook", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "renamed-book", exact: true }),
  ).toHaveAttribute("href", new RegExp(`/lib/${libraryId}`, "u"));
  await expect(page.getByLabel("Git URL", { exact: true })).toHaveCount(0);

  await openLibraryActions(page, "renamed-book");
  await page.getByRole("menuitem", { name: "Git URL", exact: true }).click();
  const gitUrlDialog = page.getByRole("dialog", { name: "Git URL" });
  await expect(gitUrlDialog.getByLabel("Git URL", { exact: true })).toHaveValue(
    new RegExp(`/git/${libraryId}$`, "u"),
  );
  await expect(
    gitUrlDialog.getByRole("button", { name: "Copy git URL", exact: true }),
  ).toBeVisible();
  await gitUrlDialog
    .getByRole("button", { name: "Close", exact: true })
    .click();

  await page.getByRole("button", { name: "Search", exact: true }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search
    .getByRole("searchbox", { name: /Search songs/u })
    .fill("Stable Route");
  const result = search.locator("li").filter({ hasText: "Stable Route" });
  await expect(result).toBeVisible({ timeout: 10_000 });
  await expect(result).toContainText("renamed-book");
  await expect(result).not.toContainText(libraryId);
  await page.keyboard.press("Escape");

  await gotoApp(page, appUrl(emptyServer.localUrl, `/lib/${libraryId}`));
  await expect(page.getByRole("link", { name: /song\.cho/u })).toBeVisible();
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
  await waitForAppUrl(page, (url) => url.pathname.startsWith("/lib/"));
  const libraryId = appPath(page.url()).split("/")[2]!;
  expect(libraryId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
  );
  await page.getByRole("link", { name: "New song", exact: true }).click();
  await page.getByLabel("File path", { exact: true }).fill("songs/private.cho");
  await page
    .getByRole("textbox", { name: "Source", exact: true })
    .fill("{title: Private Song}\n\n[C]Private lyrics\n");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await waitForAppUrl(
    page,
    (url) => url.pathname === `/lib/${libraryId}/song/songs/private.cho`,
  );
  await expect(page.getByText("Private lyrics").first()).toBeVisible();

  const libraryPath = join(emptyServer.dataDir, "libraries", libraryId);
  const authorBeforeDelete = execFileSync(
    "git",
    ["log", "-1", "--format=%an"],
    { cwd: libraryPath, encoding: "utf8" },
  ).trim();
  expect(authorBeforeDelete).toBe("E2E Library Author");

  await gotoApp(page, emptyServer.localUrl);
  await openLibraryActions(page, "private");
  await expect(page.getByRole("menuitem")).toHaveCount(5);
  const menuItemBoxes = await page.getByRole("menuitem").evaluateAll((items) =>
    items.map((item) => {
      const box = item.getBoundingClientRect();
      return {
        width: Math.round(box.width),
        height: Math.round(box.height),
        fontSize: getComputedStyle(item).fontSize,
      };
    }),
  );
  expect(new Set(menuItemBoxes.map((box) => box.width)).size).toBe(1);
  expect(new Set(menuItemBoxes.map((box) => box.height)).size).toBe(1);
  expect(new Set(menuItemBoxes.map((box) => box.fontSize)).size).toBe(1);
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
    scope: `library:${libraryId}`,
    roles: ["viewer"],
  });
  expect(readPass.grants).toEqual([
    { scope: `library:${libraryId}`, roles: ["viewer"] },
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
  const fileUrl = `${restrictedBaseUrl}/api/libraries/${libraryId}/files/songs/private.cho`;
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
    appUrl(restrictedBaseUrl, `/lib/${libraryId}/song/songs/private.cho`),
  );
  await expect(guest.getByText("Private lyrics").first()).toBeVisible();

  await gotoApp(
    page,
    appUrl(emptyServer.localUrl, `/lib/${libraryId}/song/songs/private.cho`),
  );
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  const deleteDialog = page.getByRole("dialog", { name: "Delete song" });
  await expect(deleteDialog.getByText("Delete this song?")).toBeVisible();
  await deleteDialog
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await waitForAppUrl(page, (url) => url.pathname === "/");
  const privateFiles = appUrl(emptyServer.localUrl, `/lib/${libraryId}`);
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
      url.pathname === `/lib/${libraryId}/setlist/setlists/private.musicociel`,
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
  expect(
    archivedLibraries.some((name) => name.startsWith(`${libraryId}-`)),
  ).toBe(true);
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
  const libraryId = await page.evaluate(async () => {
    const libraries = (await (
      await fetch("/api/libraries", { cache: "no-store" })
    ).json()) as Array<{ id: string; name: string }>;
    return libraries.find((library) => library.name === "private")!.id;
  });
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

  await gotoApp(page, appUrl(server.localUrl, `/lib/${libraryId}/edit`));
  await page.getByLabel("File path", { exact: true }).fill("songs/private.cho");
  await page
    .getByRole("textbox", { name: "Source", exact: true })
    .fill("{title: Private Song}\n\n[C]Private lyrics\n");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await waitForAppUrl(
    page,
    (url) => url.pathname === `/lib/${libraryId}/song/songs/private.cho`,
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
