import { expect, test } from "./fixtures.js";
import {
  appPath,
  appUrl,
  authenticateAsAdmin,
  gotoApp,
  openSessionPanel,
  startSession,
} from "./helpers.js";

test("setlist replaces current session, stages additions from search/song page, and plays songs in-place", async ({
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  await startSession(page, server, "Session replaced by setlist");
  await gotoApp(page, appUrl(server.localUrl, "/lib/e2e"));
  await expect(
    page.getByRole("link", { name: /^Back to session:/u }),
  ).toBeVisible();

  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/setlist/e2e.setlist.musicociel"),
  );
  await expect(
    page.getByRole("heading", { name: "E2E setlist" }),
  ).toBeVisible();

  // Navigate to a song page: header button now points to the setlist (replacing the session)
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/be-thou-my-vision.cho"),
  );
  const setlistBackButton = page.getByRole("link", {
    name: /^Back to setlist:/u,
  });
  await expect(setlistBackButton).toBeVisible();

  // Quick-add from song page stages into an unsaved draft
  await page.getByRole("button", { name: "Add to setlist" }).click();
  await setlistBackButton.click();

  await expect(
    page.getByRole("heading", { name: "E2E setlist" }),
  ).toBeVisible();
  const saveButton = page.getByRole("button", { name: "Save", exact: true });
  await expect(saveButton).toBeEnabled();

  // Clicking a song opens it in-place inside the setlist viewer with prev/next + Back to list
  await page
    .locator("[data-setlist-entry]")
    .first()
    .locator("button")
    .first()
    .click();
  await expect(
    page.getByRole("button", { name: "Back to list" }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Next song", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Back to list" }).first().click();
  await expect(
    page.getByRole("heading", { name: "E2E setlist" }),
  ).toBeVisible();
});

test("song titles open the metadata drawer in setlists, sessions, and standalone songs", async ({
  page,
  server,
}) => {
  const expectTitleDrawerWithoutNavigation = async (title: string) => {
    const before = appPath(page.url());
    const titleButton = page.locator("header").getByRole("link", {
      name: new RegExp(`^Song metadata — ${title}`, "u"),
    });
    const keyPart = page
      .locator("header")
      .locator(".song-identity p > span")
      .first();
    await expect(keyPart).toHaveText("Key: G");
    expect(
      await keyPart.evaluate((element) =>
        element.lastChild?.textContent?.trim(),
      ),
    ).toBe("G");
    await expect(titleButton).toHaveAttribute("href", /metadata=1/u);
    await titleButton.click();
    const drawer = page.getByRole("dialog", {
      name: `Song metadata — ${title}`,
      exact: true,
    });
    await expect(drawer).toBeVisible();
    expect(appPath(page.url())).toBe(before);
    expect(page.url()).toContain("metadata=1");
    const closeLink = drawer.getByRole("link", { name: "Close", exact: true });
    expect(await closeLink.getAttribute("href")).not.toContain("metadata=1");
    await closeLink.click();
    await expect(drawer).toHaveCount(0);
    expect(appPath(page.url())).toBe(before);
    expect(page.url()).not.toContain("metadata=1");
  };

  await authenticateAsAdmin(page, server);
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/setlist/e2e.setlist.musicociel"),
  );
  await page
    .locator("[data-setlist-entry]")
    .first()
    .locator("button")
    .first()
    .click();
  await expectTitleDrawerWithoutNavigation("Amazing Grace");

  await startSession(page, server, "Song metadata drawer");
  await expectTitleDrawerWithoutNavigation("Amazing Grace");

  await page.goto(appUrl(server.localUrl, "/lib/e2e/song/amazing-grace.cho"));
  await expectTitleDrawerWithoutNavigation("Amazing Grace");
  await page
    .locator("header")
    .getByRole("link", { name: "Back", exact: true })
    .click();
  await expect.poll(() => appPath(page.url())).toBe("/lib/e2e");
});

test("metadata drawer preserves original NWCTXT metadata and navigation links", async ({
  page,
  server,
}) => {
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/score-song.nwctxt"),
  );
  await page
    .locator("header")
    .getByRole("link", { name: /^Song metadata — NWCTXT Score/u })
    .click();
  const drawer = page.getByRole("dialog", {
    name: "Song metadata — NWCTXT Score",
    exact: true,
  });
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText("Synthetic Copyright");
  await expect(drawer).toContainText("Synthetic copyright comments");
  await expect(drawer).toContainText("4/4");
  await expect(drawer).toContainText("D");
  await expect(drawer).toContainText("nwctxt");

  const fileLinks = await drawer
    .locator("dl")
    .first()
    .locator("dd a")
    .evaluateAll((links) =>
      links.map((link) => ({
        text: link.textContent?.trim(),
        href: link.getAttribute("href"),
      })),
    );
  expect(fileLinks[0]).toEqual({
    text: "score-song.nwctxt",
    href: "#/lib/e2e/song/score-song.nwctxt",
  });
  expect(fileLinks[1]?.text).toBe("/");
  expect(fileLinks[1]?.href).toMatch(/^#\/lib\/e2e\/?/u);
  expect(fileLinks[2]).toEqual({
    text: "e2e",
    href: fileLinks[1]?.href,
  });
  await expect(
    drawer.getByRole("link", { name: "Open song", exact: true }),
  ).toHaveCount(0);
});

test("back from a metadata drawer folder link reopens the drawer", async ({
  page,
  server,
}) => {
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/song/amazing-grace.cho"),
  );
  await page
    .locator("header")
    .getByRole("link", { name: /^Song metadata — Amazing Grace/u })
    .click();
  const drawer = page.getByRole("dialog", {
    name: "Song metadata — Amazing Grace",
    exact: true,
  });
  await expect(drawer).toBeVisible();
  await drawer.getByRole("link", { name: "/", exact: true }).click();

  await expect(drawer).toHaveCount(0);
  await expect.poll(() => appPath(page.url())).toBe("/lib/e2e");
  const backButton = page
    .locator("header")
    .getByRole("link", { name: "Back", exact: true });
  await expect(backButton).toBeVisible();
  await backButton.click();

  await expect
    .poll(() => appPath(page.url()))
    .toBe("/lib/e2e/song/amazing-grace.cho");
  await expect(drawer).toBeVisible();
  expect(page.url()).toContain("metadata=1");
});

test("inline songs are visibly marked and editable in place in setlists and sessions, and sessions can save as setlist", async ({
  page,
  server,
}) => {
  await authenticateAsAdmin(page, server);
  await gotoApp(
    page,
    appUrl(server.localUrl, "/lib/e2e/setlist/e2e.setlist.musicociel"),
  );
  await expect(
    page.getByRole("heading", { name: "E2E setlist" }),
  ).toBeVisible();

  // Add an inline song in the setlist
  await page.getByRole("button", { name: "Add inline song" }).click();
  await expect(page).toHaveURL(/e2e\.setlist\.musicociel\/entry\/new/u);
  await page
    .getByRole("textbox", { name: "Title", exact: true })
    .fill("Custom Benediction");
  await page
    .getByRole("textbox", { name: "Source", exact: true })
    .fill("{title: Custom Benediction}\n{key: G}\n[G]Grace and peace");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/e2e\.setlist\.musicociel$/u);

  const inlineRow = page
    .locator('[data-inline="true"]')
    .filter({ hasText: "Custom Benediction" });
  await expect(inlineRow).toBeVisible();
  await expect(inlineRow).toContainText("Inline");

  // Save the setlist and start a session from it, then Save as setlist
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Save", exact: true }),
  ).toBeDisabled();

  await startSession(page, server, "Parity live session");
  await openSessionPanel(page);
  await page.getByRole("button", { name: "Add inline song" }).click();
  await expect(page).toHaveURL(/\/session\/[^/]+\/edit/u);
  await page
    .getByRole("textbox", { name: "Title", exact: true })
    .fill("Session Inline Song");
  await page
    .getByRole("textbox", { name: "Source", exact: true })
    .fill("{title: Session Inline Song}\n[C]Hello live");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).not.toHaveURL(/\/edit\//u);

  if (
    !(await page
      .getByRole("button", { name: "Save as setlist" })
      .isVisible()
      .catch(() => false))
  ) {
    await openSessionPanel(page);
  }

  const sessionInlineRow = page
    .locator('[data-inline="true"]')
    .filter({ hasText: "Session Inline Song" });
  await expect(sessionInlineRow).toBeVisible();

  await page.getByRole("button", { name: "Save as setlist" }).click();
  const saveAsDialog = page.getByRole("dialog", {
    name: "Save plan as setlist",
  });
  await expect(saveAsDialog).toBeVisible();
  await saveAsDialog
    .getByRole("textbox", { name: "Title", exact: true })
    .fill("Saved From Session");
  await saveAsDialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(saveAsDialog).toHaveCount(0);
});
